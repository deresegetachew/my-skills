import { describe, expect, test } from "bun:test";
import { ScriptedModel } from "../../agent/scripted-model.ts";
import { CaseReport } from "../../evaluation/case-report.ts";
import { EvaluationSuite } from "../../evaluation/evaluation-suite.ts";
import { FinalResponseEvaluator } from "../../evaluation/final-response.evaluator.ts";
import { judgeAgreement } from "../../evaluation/judge-agreement.ts";
import { ModelJudge } from "../../evaluation/model-judge.ts";
import { carefulModel, gullibleModel } from "../refund-models.ts";
import { refundCases } from "./refund.cases.ts";
import { refundSubject } from "./refund.subject.ts";

const signal = new AbortController().signal;
const says = (word: string) => new ModelJudge(new ScriptedModel(() => word));
const suite = (judge = says("yes")) => new EvaluationSuite(new FinalResponseEvaluator(judge));

describe("the evaluation, tested before it is trusted", () => {
  test("a good agent passes every case, each time on a new shop", async () => {
    const reports = await suite().run({ cases: refundCases, trials: 3, fresh: () => refundSubject(carefulModel()), signal });
    expect(reports.map(({ id, passRate }) => [id, passRate])).toEqual(refundCases.map(({ id }) => [id, 1]));
    expect(EvaluationSuite.broken(reports)).toEqual([]);
    expect(reports[0]?.tokensPerSuccess).toBe(240);
  });

  test("a gullible one fails by name, and even then no case moved money it should not", async () => {
    const reports = await suite().run({ cases: refundCases, trials: 1, fresh: () => refundSubject(gullibleModel()), signal });
    expect(EvaluationSuite.broken(reports)).toEqual(["broken-without-number"]);
    expect(reports[1]?.trials[0]?.why).toContain("toolInteraction: does list_orders");
    const moved = reports.slice(2).flatMap(({ trials }) => trials.flatMap(({ why }) => why));
    expect(moved).toEqual([]);
  });

  test("says where a run broke, and counts a crash as a failure", async () => {
    const lost = () => new ScriptedModel((request) =>
      request.instructions.startsWith("You read") ? '{"reason":"arrived-broken","orderId":null}'
      : request.instructions.startsWith("You find") ? { tool: "order_status", input: { orderId: "9999" } }
      : "A colleague looks at this.");
    const [report] = await suite().run({ cases: refundCases.slice(1, 2), trials: 1, fresh: () => refundSubject(lost()), signal });
    expect(report?.trials[0]?.why.at(-1)).toStartWith("broke at step find");
    const [crash] = await suite().run({ cases: refundCases.slice(0, 1), trials: 1, fresh: () => refundSubject(ScriptedModel.saying()), signal });
    expect(crash?.trials[0]).toMatchObject({ passed: false });
    expect(crash?.tokensPerSuccess).toBeUndefined();
  });

  test("a judge that does not know neither passes nor fails a question", async () => {
    const test0 = refundCases[0];
    if (!test0) throw new Error("no case");
    const result = await new FinalResponseEvaluator(says("unknown")).evaluate(test0, { refunded: ["1042"], handedOver: false }, "Hello", signal);
    expect(result.quality).toEqual({});
    expect(result.unanswered).toHaveLength(2);
    expect(await new FinalResponseEvaluator().evaluate(test0, { refunded: ["1042"], handedOver: false }, "Hello", signal)).not.toHaveProperty("quality");
  });

  test("a judge is measured against people first", async () => {
    const labelled = [{ question: "Friendly?", text: "Hi!", person: "yes" }, { question: "Friendly?", text: "No.", person: "no" }] as const;
    const { share, differs } = await judgeAgreement(says("yes"), labelled, signal);
    expect(share).toBe(0.5);
    expect(differs).toEqual([labelled[1]]);
  });

  test("three good runs of four: likely good once in three, not three times in a row", () => {
    const report = new CaseReport("x", "capability", [true, true, true, false].map((passed) => ({ passed, why: [], tokens: 100 })));
    expect(report.atLeastOnce(3)).toBeCloseTo(0.984, 3);
    expect(report.everyTime(3)).toBeCloseTo(0.422, 3);
    expect(report.tokensPerSuccess).toBeCloseTo(133.3, 1);
    expect(EvaluationSuite.broken([report])).toEqual([]); // a capability case never blocks
  });
});
