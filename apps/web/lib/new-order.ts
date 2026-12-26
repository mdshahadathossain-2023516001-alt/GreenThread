// The rules of the "New order" form. They repeat the limits of CreateOrder in
// @greenthread/schema, so the person sees the reason before anything is sent.
export type OrderForm = { po_number: string; product: string; pieces: string; start_date: string; end_date: string };
export type OrderField = keyof OrderForm;
/** Names of the messages in orders:create.errors. */
export type OrderProblem = "required" | "too_long" | "pieces" | "end_before_start";

export const EMPTY_ORDER: OrderForm = { po_number: "", product: "", pieces: "", start_date: "", end_date: "" };
export const PO_MAX = 100;
export const PRODUCT_MAX = 300;
export const PIECES_MAX = 100_000_000;

export function orderProblems(f: OrderForm): Partial<Record<OrderField, OrderProblem>> {
  const out: Partial<Record<OrderField, OrderProblem>> = {};
  const text = (k: "po_number" | "product", max: number) => {
    const n = f[k].trim().length;
    if (n === 0) out[k] = "required";
    else if (n > max) out[k] = "too_long";
  };
  text("po_number", PO_MAX);
  text("product", PRODUCT_MAX);
  if (!/^\d+$/.test(f.pieces.trim()) || Number(f.pieces) < 1 || Number(f.pieces) > PIECES_MAX) out.pieces = "pieces";
  if (!f.start_date) out.start_date = "required";
  if (!f.end_date) out.end_date = "required";
  else if (f.start_date && f.end_date < f.start_date) out.end_date = "end_before_start";
  return out;
}

/** The body of POST /api/v1/factories/{id}/orders. */
export function orderBody(f: OrderForm) {
  return { po_number: f.po_number.trim(), product: f.product.trim(), pieces: Number(f.pieces), start_date: f.start_date, end_date: f.end_date };
}
