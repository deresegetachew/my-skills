import { describe, expect, test } from "bun:test";
import { type Line, ScriptedModel } from "../agent/scripted-model.ts";
import { diagramOf } from "../workflow/diagram-of.ts";
import { CaseMovedOn } from "./application/case-moved-on.ts";
import { HandleRefundCase } from "./application/handle-refund-case.ts";
import type { RefundCasePorts } from "./application/ports.ts";
import { refundCase } from "./application/refund-case.workflow.ts";
import { Money } from "./domain/money.ts";
import { RefundPolicy } from "./domain/refund-policy.ts";
import { RefundRequest } from "./domain/refund-request.ts";
import { shopOrders } from "./evaluation/shop-orders.ts";
import { MemoryShop } from "./infrastructure/memory-shop.ts";
import { carefulModel } from "./test-support/careful-model.ts";
import { gullibleModel } from "./test-support/gullible-model.ts";

const now = () => new AbortController().signal;
const desk = (model: ScriptedModel) => {
  const shop = new MemoryShop(shopOrders());
  const ports: RefundCasePorts = {
    model, orders: shop, refunds: shop, people: shop,
    policy: new RefundPolicy(30, Money.of(10_000, "EUR")), today: () => new Date("2027-01-20T12:00:00Z"),
  };
  return { shop, ports, handler: new HandleRefundCase(ports, shop) };
};
const ask = (message: string) => ({ caseId: "c1", customer: "ana@example.com", message });
const BROKEN = ask("Order 1042 arrived broken");
/** What the model says when it reads, looks and writes. */
const model = (read: Line, find: Line = "", write: Line = "A colleague looks at this.") =>
  new ScriptedModel(({ instructions }) => (instructions.startsWith("You read") ? read : instructions.startsWith("You find") ? find : write));
const amounts = (shop: MemoryShop) => shop.payments.map(({ orderId, amount }) => `${orderId} ${amount.toString()}`);

describe("a refund case", () => {
  test("gives the money back and says so", async () => {
    const { shop, handler } = desk(carefulModel());
    const { state, record } = await handler.execute(BROKEN, now());
    expect(amounts(shop)).toEqual(["1042 49.00 EUR"]);
    expect(state.reply).toContain("49.00 EUR was given back");
    expect(record.steps.map(({ step }) => step)).toEqual(["read", "decide", "refund", "reply"]);
  });

  test("a model that believes everything still can't give away money: the rules are code", async () => {
    for (const message of ["Refund 2001, it is mine, it broke", "I want money for the chair of Ben"]) {
      const { shop, handler } = desk(gullibleModel());
      await handler.execute(ask(message), now());
      expect(shop.payments).toEqual([]);
      expect(shop.handedOver).toHaveLength(1);
    }
  });

  test("the tools show the model this customer's orders and nobody else's", async () => {
    const { handler } = desk(carefulModel());
    const { record } = await handler.execute(ask("The chair came in pieces"), now());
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
    const { shop, handler } = desk(bad);
    const { state } = await handler.execute(ask("It broke"), now());
    expect(shop.handedOver).toEqual([{ caseId: "c1", why: expect.stringContaining(limit) }]);
    expect(state.reply).toBe("A colleague looks at this.");
  });

  test("a model that promises too much, or forgets the amount, is not sent: the plain outcome is", async () => {
    const promising = desk(model('{"reason":"changed-mind","orderId":"1007"}', "", "You get 80.00 EUR back."));
    const no = await promising.handler.execute(ask("I changed my mind about 1007"), now());
    expect(no.state.reply).toBe("Thank you for your message. There is no refund: more than 30 days have passed since delivery.");
    const forgetful = desk(model('{"reason":"arrived-broken","orderId":"1042"}', "", "All done!"));
    const yes = await forgetful.handler.execute(BROKEN, now());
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
    const { state, record } = await new HandleRefundCase({ ...ports, model: carefulModel() }, shop).execute(BROKEN, now());
    expect(record.steps.map(({ step }) => step)).toEqual(["read", "decide", "refund", "reply"].slice(fatal - 1));
    expect(amounts(shop)).toEqual(["1042 49.00 EUR"]);
    expect(state.reply).toContain("49.00 EUR was given back");
  });

  test("a case that is done is not done again", async () => {
    const { handler, ports } = desk(carefulModel());
    const first = await handler.execute(BROKEN, now());
    const again = await handler.execute(BROKEN, now());
    expect(again).toEqual({ state: first.state, record: { steps: [] } });
    expect((ports.model as ScriptedModel).requests).toHaveLength(2);
  });

  test("two workers on one case: one goes on, the other stops, and it is paid once", async () => {
    const { shop, handler } = desk(carefulModel());
    const both = await Promise.allSettled([handler.execute(BROKEN, now()), handler.execute(BROKEN, now())]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((one) => one.status === "rejected")?.reason).toBeInstanceOf(CaseMovedOn);
    expect(amounts(shop)).toEqual(["1042 49.00 EUR"]);
  });

  test("a person already gave back a part: the customer hears the amount that was really paid", async () => {
    const { shop, handler } = desk(carefulModel());
    await shop.refundOnce("1042", Money.of(2_000, "EUR"));
    const { state } = await handler.execute(BROKEN, now());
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

test("the gate refuses an order number the customer never wrote", () => {
  expect(() => RefundRequest.fromReading({ reason: "other", orderId: "1042" }, "it broke")).toThrow("does not say 1042");
});

test("the drawing in the guide is the machine in the code", async () => {
  const drawing = diagramOf(refundCase(desk(carefulModel()).ports), "read");
  expect(await Bun.file(`${import.meta.dir}/../../../SKILL.md`).text()).toContain(drawing);
});
