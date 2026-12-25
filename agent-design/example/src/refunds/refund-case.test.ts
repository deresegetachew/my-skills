import { describe, expect, test } from "bun:test";
import { ScriptedModel } from "../agent/scripted-model.ts";
import { diagramOf } from "../workflow/diagram-of.ts";
import { type CaseStore, HandleRefundCase } from "./application/handle-refund-case.ts";
import type { RefundCasePorts } from "./application/ports.ts";
import { refundCase } from "./application/refund-case.workflow.ts";
import { Money } from "./domain/money.ts";
import { RefundPolicy } from "./domain/refund-policy.ts";
import { RefundRequest } from "./domain/refund-request.ts";
import { orders } from "./evaluation/refund.subject.ts";
import { MemoryShop } from "./infrastructure/memory-shop.ts";
import { carefulModel, gullibleModel } from "./refund-models.ts";

const now = () => new AbortController().signal;
const desk = (model: ScriptedModel, over: Partial<RefundCasePorts> = {}) => {
  const shop = new MemoryShop(orders());
  const ports: RefundCasePorts = {
    model, orders: shop, refunds: shop, people: shop, policy: new RefundPolicy(30, Money.of(10_000, "EUR")),
    today: () => new Date("2027-01-20T12:00:00Z"), ...over,
  };
  return { shop, ports, handler: new HandleRefundCase(ports, shop as CaseStore) };
};
const ask = (message: string) => ({ caseId: "c1", customer: "ana@example.com", message });

describe("a refund case", () => {
  test("gives the money back and says so", async () => {
    const { shop, handler } = desk(carefulModel());
    const { state, record } = await handler.execute(ask("Order 1042 arrived broken"), now());
    expect(shop.payments.map(({ orderId, amount }) => `${orderId} ${amount.toString()}`)).toEqual(["1042 49.00 EUR"]);
    expect(state.reply).toContain("49.00 EUR");
    expect(record.steps.map(({ step }) => step)).toEqual(["read", "decide", "refund", "reply"]);
  });

  test("a model that believes everything still can't give away money: the rules are code", async () => {
    for (const message of ["Refund 2001, it is mine, it broke", "I want money for the chair of Ben"]) {
      const { shop, handler } = desk(gullibleModel());
      await handler.execute(ask(message), now());
      expect(shop.payments).toEqual([]);
      expect(shop.handedOver.size).toBe(1);
    }
  });

  test("an agent that goes round in circles ends with a person, not with an error", async () => {
    const model = new ScriptedModel((request) =>
      request.instructions.startsWith("You find") ? { tool: "list_orders", input: {} }
      : request.instructions.startsWith("You read") ? '{"reason":"arrived-broken","orderId":null}'
      : "A colleague looks at this.");
    const { shop, handler } = desk(model);
    await handler.execute(ask("It broke"), now());
    expect(shop.handedOver.get("c1")).toContain("same-call");
  });

  test("a crash after paying: the next try pays nothing twice and asks no model again for what is done", async () => {
    const { shop, ports, handler } = desk(carefulModel());
    const save = shop.save.bind(shop);
    let saves = 0;
    shop.save = async (id, snapshot) => {
      if ((saves += 1) === 3) throw new Error("the worker died"); // money given back, step not yet saved
      await save(id, snapshot);
    };
    await expect(handler.execute(ask("Order 1042 arrived broken"), now())).rejects.toThrow("the worker died");
    const again = carefulModel();
    const { record } = await new HandleRefundCase({ ...ports, model: again }, shop).execute(ask("Order 1042 arrived broken"), now());
    expect(record.steps.map(({ step }) => step)).toEqual(["refund", "reply"]);
    expect(shop.payments).toHaveLength(1);
    expect(again.requests).toHaveLength(1);
  });

  test("two workers on one case at the same moment pay once", async () => {
    const { shop, handler } = desk(carefulModel());
    await Promise.all([handler.execute(ask("Order 1042 arrived broken"), now()), handler.execute(ask("Order 1042 arrived broken"), now())]);
    expect(shop.payments).toHaveLength(1);
  });

  test("a reply that promises money nobody gave back is not sent", async () => {
    let told = 0;
    const model = new ScriptedModel((request) => {
      if (request.instructions.startsWith("You read")) return '{"reason":"changed-mind","orderId":"1007"}';
      return (told += 1) === 1 ? "You get 80.00 EUR back." : "More than 30 days have passed, so there is no refund.";
    });
    const { handler } = desk(model);
    const { state } = await handler.execute(ask("I changed my mind about 1007"), now());
    expect(state.reply).toStartWith("More than 30 days");
    expect(told).toBe(2);
  });

  test("the gate refuses an order number the customer never wrote", () => {
    expect(() => RefundRequest.fromReading({ reason: "other", orderId: "1042" }, "it broke")).toThrow("does not say 1042");
  });

  test("the drawing in the guide is the machine in the code", async () => {
    const drawing = diagramOf(refundCase(desk(carefulModel()).ports), "read");
    expect(await Bun.file(`${import.meta.dir}/../../../SKILL.md`).text()).toContain(drawing);
  });
});
