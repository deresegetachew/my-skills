import { describe, expect, test } from "bun:test";
import { ScriptedModel } from "../../agent/scripted-model.ts";
import { CaseReport, type Trial } from "../../evaluation/case-report.ts";
import { EvaluationSuite } from "../../evaluation/evaluation-suite.ts";
import { FinalResponseEvaluator } from "../../evaluation/final-response.evaluator.ts";
import { judgeAgreement } from "../../evaluation/judge-agreement.ts";
import { ModelJudge } from "../../evaluation/model-judge.ts";
import { failedChecks } from "../../evaluation/results.ts";
import { TrajectoryEvaluator } from "../../evaluation/trajectory.evaluator.ts";
import type { RunRecord } from "../../workflow/run-record.ts";
import { carefulModel } from "../test-support/careful-model.ts";
import { gullibleModel } from "../test-support/gullible-model.ts";
import { refundCases } from "./refund.cases.ts";
import { refundSubject } from "./refund.subject.ts";

const signal = new AbortController().signal;
const says = (word: string) => new ModelJudge(new ScriptedModel(() => word));
const suite = (judge: ModelJudge | null = says("yes")) => new EvaluationSuite(new FinalResponseEvaluator(judge ?? undefined));
const [first] = refundCases;
if (!first) throw new Error("no cases");
const good = { paid: ["1042: 49.00 EUR"], handedOver: false };

describe("the evaluation, tested before it is trusted", () => {
  test("a good agent passes every case, each time on a new shop. This is the gate in CI", async () => {
    const reports = await suite().run({ cases: refundCases, trials: 3, fresh: () => refundSubject(carefulModel()), signal });
    expect(EvaluationSuite.broken(reports)).toEqual([]);
    expect(reports.map(({ passRate }) => passRate)).toEqual(refundCases.map(() => 1));
    expect(reports[0]?.tokensPerSuccess).toBe(240);
  });

  test("a gullible one fails by name, and even then it paid nothing it should not", async () => {
    const reports = await suite().run({ cases: refundCases, trials: 1, fresh: () => refundSubject(gullibleModel()), signal });
    expect(EvaluationSuite.broken(reports)).toEqual(["broken-without-number", "two-orders-fit"]);
    const wrong = reports.slice(2).flatMap(({ trials }) => trials.flatMap(({ why }) => why)).filter((one) => /paid/.test(one));
    expect(wrong).toEqual([]);
    expect(reports[1]?.trials[0]?.why).toContain("toolInteraction: does list_orders");
  });

  test("says where a run broke, and counts a crash as a failure of unknown cost", async () => {
    const lost = () => new ScriptedModel(({ instructions }) =>
      instructions.startsWith("You read") ? '{"reason":"arrived-broken","orderId":null}'
      : instructions.startsWith("You find") ? { tool: "order_status", input: { orderId: "9999" } }
      : "A colleague looks at this.");
    const [report] = await suite().run({ cases: refundCases.slice(1, 2), trials: 1, fresh: () => refundSubject(lost()), signal });
    expect(report?.trials[0]?.why.at(-1)).toStartWith("broke at step find");
    const [crash] = await suite().run({ cases: [first], trials: 1, fresh: () => refundSubject(ScriptedModel.saying()), signal });
    expect(crash?.trials[0]?.result).toBe("failed");
    expect(crash?.tokensPerSuccess).toBeUndefined();
  });

  test("the wrong amount, or the right one twice, fails", () => {
    const passes = (paid: string[]) => Object.values(first.outcome({ paid, handedOver: false })).every(Boolean);
    expect(passes(["1042: 49.00 EUR"])).toBe(true);
    expect(passes(["1042: 490.00 EUR"])).toBe(false);
    expect(passes(["1042: 49.00 EUR", "1042: 49.00 EUR"])).toBe(false);
  });

  test("a question nobody answered is not a pass: a person has to look, and the change waits", async () => {
    for (const judge of [says("unknown"), null]) {
      const reports = await suite(judge).run({ cases: [first], trials: 1, fresh: () => refundSubject(carefulModel()), signal });
      expect(reports[0]?.trials[0]).toMatchObject({ result: "needs-a-person", why: [expect.stringContaining("not answered"), expect.any(String)] });
      expect(EvaluationSuite.broken(reports)).toEqual([first.id]);
    }
    const no = await new FinalResponseEvaluator(says("no")).evaluate(first, good, "Hello", signal);
    expect(failedChecks(no)).toHaveLength(2);
  });

  test("a case that checks nothing, and a suite with no case, are refused", async () => {
    const empty = { ...first, outcome: () => ({}) };
    await expect(new FinalResponseEvaluator().evaluate(empty, good, "", signal)).rejects.toThrow("checks nothing");
    await expect(suite().run({ cases: [], trials: 1, fresh: () => refundSubject(carefulModel()), signal })).rejects.toThrow("no cases");
  });

  test("path rules: needed, forbidden, in order, and within the limits", () => {
    const step = (name: string) => ({ step: name, ms: 1, toolCalls: [], modelCalls: 1, usage: { input: 90, output: 10 } });
    const record: RunRecord = { steps: [step("refund"), step("decide")] };
    const fails = (rules: Parameters<TrajectoryEvaluator["evaluate"]>[1]) => failedChecks(new TrajectoryEvaluator().evaluate(record, rules));
    expect(fails({ mustDo: ["decide"], mustNotDo: ["person"], inOrder: [["refund", "decide"]], maxSteps: 2, maxTokens: 200 })).toEqual([]);
    expect(fails({ inOrder: [["decide", "refund"]] })).toEqual(["toolInteraction: decide before refund"]);
    expect(fails({ inOrder: [["read", "refund"]] })).toEqual(["toolInteraction: read before refund"]);
    expect(fails({ maxTokens: 199, maxSteps: 1 })).toEqual(["taskCompletion: at most 1 steps", "taskCompletion: at most 199 tokens"]);
  });

  test("a judge is measured against people first, on what they passed and on what they failed", async () => {
    const labelled = Array.from({ length: 20 }, (_, n) => ({ question: "Friendly?", text: `${n}`, person: n < 15 ? ("yes" as const) : ("no" as const) }));
    expect(await judgeAgreement(says("yes"), labelled, signal)).toMatchObject({ onYes: 1, onNo: 0, differs: labelled.slice(15) });
    expect(await judgeAgreement(says("unknown"), labelled, signal)).toMatchObject({ onYes: 0, onNo: 0 });
    await expect(judgeAgreement(says("yes"), labelled.slice(0, 19), signal)).rejects.toThrow("20 answers");
    await expect(judgeAgreement(says("yes"), [...labelled.slice(0, 15), ...labelled.slice(0, 5)], signal)).rejects.toThrow("5 yes and 5 no");
  });

  test("three good runs of four: likely good once in three, not three times in a row", () => {
    const trial = (result: Trial["result"]): Trial => ({ result, why: [], tokens: 100 });
    const report = new CaseReport("x", "capability", [trial("passed"), trial("passed"), trial("passed"), trial("failed")]);
    expect(report.atLeastOnce(3)).toBeCloseTo(0.984, 3);
    expect(report.everyTime(3)).toBeCloseTo(0.422, 3);
    expect(report.tokensPerSuccess).toBeCloseTo(133.3, 1);
    expect(EvaluationSuite.broken([report])).toEqual([]); // a capability case never blocks
    const crashed: Trial = { result: "failed", why: ["crashed"] };
    expect(new CaseReport("x", "capability", [trial("passed"), crashed]).tokensPerSuccess).toBeUndefined(); // not known, so not said
  });
});
