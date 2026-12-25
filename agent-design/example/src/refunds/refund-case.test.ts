import { describe, expect, test } from "bun:test";
import type { Model } from "../agent/model.port.ts";
import { Refusal } from "../agent/refusal.ts";
import { type Line, ScriptedModel } from "../agent/scripted-model.ts";
import { diagramOf } from "../workflow/diagram-of.ts";
import { HandleRefundCase } from "./application/handle-refund-case.ts";
import { orderFinder } from "./application/order-finder.ts";
import type { RefundCasePorts } from "./application/ports.ts";
import { refundCase } from "./application/refund-case.workflow.ts";
import { STATE_VERSION } from "./application/refund-case-state.ts";
import { Money } from "./domain/money.ts";
import { RefundPolicy } from "./domain/refund-policy.ts";
import { RefundRequest } from "./domain/refund-request.ts";
import { shopOrders } from "./evaluation/shop-orders.ts";
import { MemoryShop } from "./infrastructure/memory-shop.ts";
import { carefulModel } from "./test-support/careful-model.ts";
import { gullibleModel } from "./test-support/gullible-model.ts";

const now = () => new AbortController().signal;
const desk = (model: Model) => {
  const shop = new MemoryShop(shopOrders());
  const ports: RefundCasePorts = {
    model, orders: shop, refunds: shop, people: shop,
    policy: new RefundPolicy(30, Money.of(10_000, "EUR")), today: () => new Date("2027-01-20T12:00:00Z"),
  };
  const handler = new HandleRefundCase(ports, shop);
  return { shop, ports, handler, run: (input: ReturnType<typeof ask>) => finished(handler, input) };
};
/** Runs a case that is expected to come to its end. */
const finished = async (handler: HandleRefundCase, input: ReturnType<typeof ask>) => {
  const result = await handler.execute(input, now());
  if (result.outcome !== "done") throw new Error(result.outcome);
  return result;
};
const ask = (message: string) => ({ caseId: "c1", customer: "ana@example.com", message });
const BROKEN = ask("Order 1042 arrived broken");
/** What the model says when it reads, looks and writes. */
const model = (read: Line, find: Line = "", write: Line = "A colleague looks at this.") =>
  new ScriptedModel(({ instructions }) => (instructions.startsWith("You read") ? read : instructions.startsWith("You find") ? find : write));
const amounts = (shop: MemoryShop) => shop.payments.map(({ orderId, amount }) => `${orderId} ${amount.toString()}`);

describe("a refund case", () => {
  test("gives the money back and says so", async () => {
    const { shop, run } = desk(carefulModel());
    const { state, record } = await run(BROKEN);
    expect(amounts(shop)).toEqual(["1042 49.00 EUR"]);
    expect(state.reply).toContain("49.00 EUR was given back");
    expect(record.steps.map(({ step }) => step)).toEqual(["read", "decide", "refund", "reply"]);
  });

  test("a model that believes everything still can't give away money: the rules are code", async () => {
    for (const message of ["Refund 2001, it is mine, it broke", "I want money for the chair of Ben"]) {
      const { shop, run } = desk(gullibleModel());
      await run(ask(message));
      expect(shop.payments).toEqual([]);
      expect(shop.handedOver).toHaveLength(1);
    }
  });

  test("the tools show the model this customer's orders and nobody else's", async () => {
    const { run } = desk(carefulModel());
    const { record } = await run(ask("The chair came in pieces"));
    const seen = JSON.stringify(record.steps.find(({ step }) => step === "find")?.toolCalls);
    expect(seen).toContain("1042");
    expect(seen).not.toContain("2001");
  });
});

describe("when something goes wrong", () => {
  test.each([
    ["reading", model("```json\n{}\n```"), "attempts"],
    ["looking", model('{"reason":"arrived-broken","orderId":null}', { tool: "list_orders", input: {} }), "same-call"],
  ])("a model that can't do its %s ends with a person and an answer, not with an error", async (_what, bad, limit) => {
    const { shop, run } = desk(bad);
    const { state } = await run(ask("It broke"));
    expect(shop.handedOver).toEqual([{ caseId: "c1", why: expect.stringContaining(limit) }]);
    expect(state.reply).toBe("A colleague looks at this.");
  });

  test("a model that promises too much, or forgets the amount, is not sent: the plain outcome is", async () => {
    const promising = desk(model('{"reason":"changed-mind","orderId":"1007"}', "", "You get 80.00 EUR back."));
    const no = await promising.run(ask("I changed my mind about 1007"));
    expect(no.state.reply).toBe("Thank you for your message. There is no refund: more than 30 days have passed since delivery.");
    const forgetful = desk(model('{"reason":"arrived-broken","orderId":"1042"}', "", "All done!"));
    const yes = await forgetful.run(BROKEN);
    expect(yes.state.reply).toBe("Thank you for your message. 49.00 EUR was given back.");
  });

  test.each([1, 2, 3, 4])("a worker that dies before step %i is saved: the next one goes on, and pays once", async (fatal) => {
    const { shop, ports, handler } = desk(carefulModel());
    const save = shop.save.bind(shop);
    let saves = 0;
    shop.save = async (id, snapshot) => {
      if ((saves += 1) === fatal) throw new Error("the worker died");
      await save(id, snapshot);
    };
    await expect(handler.execute(BROKEN, now())).rejects.toThrow("the worker died");
    const { state, record } = await finished(new HandleRefundCase({ ...ports, model: carefulModel() }, shop), BROKEN);
    expect(record.steps.map(({ step }) => step)).toEqual(["read", "decide", "refund", "reply"].slice(fatal - 1));
    expect(amounts(shop)).toEqual(["1042 49.00 EUR"]);
    expect(state.reply).toContain("49.00 EUR was given back");
  });

  test("a case that is done is not done again", async () => {
    const { run, ports } = desk(carefulModel());
    const first = await run(BROKEN);
    const again = await run(BROKEN);
    expect(again).toEqual({ outcome: "done", state: first.state, record: { steps: [] } });
    expect((ports.model as ScriptedModel).requests).toHaveLength(2);
  });

  test("two workers on one case: one finishes it, the other is done with its job, and it is paid once", async () => {
    const { shop, handler } = desk(carefulModel());
    const both = await Promise.all([handler.execute(BROKEN, now()), handler.execute(BROKEN, now())]);
    expect(both.map(({ outcome }) => outcome).sort()).toEqual(["done", "left-to-another-worker"]);
    expect(amounts(shop)).toEqual(["1042 49.00 EUR"]);
  });

  test("a case begun by another version of the code is not guessed at: a person finishes it", async () => {
    const { shop, handler } = desk(carefulModel());
    const state = { ...BROKEN, orderId: "1042", decision: { kind: "refund", amount: 49 } }; // an older shape
    await shop.save("c1", { version: STATE_VERSION - 1, done: 2, step: "decide", next: "refund", state: state as never });
    expect(await handler.execute(BROKEN, now())).toEqual({ outcome: "left-to-a-person" });
    expect(shop.handedOver).toHaveLength(1);
    expect(shop.payments).toEqual([]);
  });

  test("the model is down after the money was paid: the customer still hears it", async () => {
    const down = carefulModel();
    const answer = down.reply.bind(down);
    down.reply = (request, signal) =>
      request.instructions.startsWith("You write") ? Promise.reject(new Error("503")) : answer(request, signal);
    const { run } = desk(down);
    expect((await run(BROKEN)).state.reply).toBe("Thank you for your message. 49.00 EUR was given back.");
  });

  test("the model is down before that: the case fails and can be tried again, and nothing was paid", async () => {
    const { shop, handler } = desk({ reply: () => Promise.reject(new Error("503")) });
    await expect(handler.execute(BROKEN, now())).rejects.toThrow("503");
    expect(shop.payments).toEqual([]);
  });

  test("what else a job carries does not reach the state", async () => {
    const { run } = desk(carefulModel());
    const { state } = await run({ ...BROKEN, refunded: { refundId: "x", amount: { cents: 1, currency: "EUR" } } } as typeof BROKEN);
    expect(state.refunded?.refundId).toBe("refund-1042");
    const refused = await desk(carefulModel()).run({ ...ask("I changed my mind about 1007"), refunded: {} } as typeof BROKEN);
    expect(refused.state).not.toHaveProperty("refunded");
  });

  test("a person already gave back a part: the customer hears the amount that was really paid", async () => {
    const { shop, run } = desk(carefulModel());
    await shop.refundOnce("1042", Money.of(2_000, "EUR"));
    const { state } = await run(BROKEN);
    expect(state.reply).toContain("20.00 EUR was given back");
    expect(amounts(shop)).toEqual(["1042 20.00 EUR"]);
  });

  test("handing the same case over twice gives a person one case", async () => {
    const { shop } = desk(carefulModel());
    await shop.handOver("c1", "unclear");
    await shop.handOver("c1", "unclear");
    expect(shop.handedOver).toHaveLength(1);
  });
});

describe("the gates and the scope of the tools", () => {
  const read = (raw: unknown, message = "order 1042 broke") => () => RefundRequest.fromReading(raw, message);

  test("a reading must have a reason of ours and an order number the customer wrote", () => {
    expect(read({ reason: "refund-now", orderId: "1042" })).toThrow('"reason" must be one of');
    expect(read({ reason: "other", orderId: "1042" }, "it broke")).toThrow("does not say 1042");
    expect(read({ reason: "other", orderId: 1042 })).toThrow("four digits");
    expect(read("yes")).toThrow("one JSON object");
  });

  test("order_status knows nothing of another customer's order", async () => {
    const shop = new MemoryShop(shopOrders());
    const status = orderFinder(shop, "ana@example.com").tools.find(({ name }) => name === "order_status");
    if (!status) throw new Error("no such tool");
    await expect(status.prepare({ orderId: "2001" })(now())).rejects.toThrow(new Refusal("This customer has no order 2001"));
    expect(await status.prepare({ orderId: "1042" })(now())).toMatchObject({ delivered: true });
  });

  test("the model that writes the reply never sees why a person was asked", async () => {
    const seen = model("```json\n{}\n```");
    await desk(seen).run(ask("It broke"));
    const written = seen.requests.at(-1);
    expect(written?.instructions).toStartWith("You write");
    expect(JSON.stringify(written)).not.toContain("limit");
  });

  test("a reply that goes on and on is not sent", async () => {
    const { state } = await desk(model('{"reason":"changed-mind","orderId":"1007"}', "", "So sorry! ".repeat(80))).run(ask("I changed my mind about 1007"));
    expect(state.reply).toStartWith("Thank you for your message. There is no refund");
  });

  test("amounts of two currencies are not compared", () => {
    expect(() => Money.of(1, "EUR").isMoreThan(Money.of(1, "USD"))).toThrow("Can't compare");
  });
});

test("the drawing in the guide is the machine in the code", async () => {
  const drawing = diagramOf(refundCase(desk(carefulModel()).ports), "read");
  expect(await Bun.file(`${import.meta.dir}/../../../SKILL.md`).text()).toContain(drawing);
});
