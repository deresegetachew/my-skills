import { Money } from "../domain/money.ts";
import { Order } from "../domain/order.ts";

const eur = (euros: number): Money => Money.of(euros * 100, "EUR");
const ana = { customer: "ana@example.com", refunded: false };
const lately = new Date("2027-01-14T09:00:00Z");

/** The orders of every test case. Fixed, like the date they are judged on, so the right answer never changes. */
export const shopOrders = (): Order[] => [
  new Order({ ...ana, id: "1042", item: "blue lamp", paid: eur(49), deliveredOn: lately }),
  new Order({ ...ana, id: "1061", item: "green lamp", paid: eur(55), deliveredOn: lately }),
  new Order({ ...ana, id: "1007", item: "rug", paid: eur(80), deliveredOn: new Date("2026-10-02T09:00:00Z") }),
  new Order({ ...ana, id: "1033", item: "mirror", paid: eur(35), deliveredOn: lately, refunded: true }),
  new Order({ ...ana, id: "1050", item: "desk", paid: eur(420), deliveredOn: lately }),
  new Order({ id: "2001", customer: "ben@example.com", item: "chair", paid: eur(60), deliveredOn: lately, refunded: false }),
];
