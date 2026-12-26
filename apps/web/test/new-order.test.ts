import assert from "node:assert/strict";
import { test } from "node:test";
import { CreateOrder } from "@greenthread/schema";
import { EMPTY_ORDER, orderBody, orderProblems, type OrderForm } from "../lib/new-order.ts";

const good: OrderForm = { po_number: " PO-9 ", product: "Tee", pieces: "1200", start_date: "2026-12-01", end_date: "2026-12-01" };

test("a complete order has no problems and the server's own rules accept it", () => {
  assert.deepEqual(orderProblems(good), {});
  assert.deepEqual(CreateOrder.parse(orderBody(good)), { po_number: "PO-9", product: "Tee", pieces: 1200, start_date: "2026-12-01", end_date: "2026-12-01" });
});

test("every empty field is named", () => {
  assert.deepEqual(orderProblems(EMPTY_ORDER), { po_number: "required", product: "required", pieces: "pieces", start_date: "required", end_date: "required" });
});

test("the form refuses what the server refuses", () => {
  const cases: [Partial<OrderForm>, string, string][] = [
    [{ po_number: "   " }, "po_number", "required"],
    [{ po_number: "x".repeat(101) }, "po_number", "too_long"],
    [{ product: "x".repeat(301) }, "product", "too_long"],
    [{ pieces: "0" }, "pieces", "pieces"],
    [{ pieces: "-5" }, "pieces", "pieces"],
    [{ pieces: "1.5" }, "pieces", "pieces"],
    [{ pieces: "100000001" }, "pieces", "pieces"],
    [{ end_date: "2026-11-30" }, "end_date", "end_before_start"],
  ];
  for (const [change, field, problem] of cases) {
    const form = { ...good, ...change };
    assert.deepEqual(orderProblems(form), { [field]: problem });
    assert.equal(CreateOrder.safeParse(orderBody(form)).success, false, JSON.stringify(change));
  }
});
