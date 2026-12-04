import { SetAllocations } from "@greenthread/schema";
import { fromPostgrest } from "@/lib/http";
import { body, loadOrder, requireRole, route } from "@/lib/route";

// PUT /api/v1/orders/{id}/allocations: set the lines and periods an order ran
// on. Replaces earlier allocations and runs allocate_order, which returns the
// new draft passport. The allocation check shows whether the factory's
// emissions in that window are fully accounted for (orders + unallocated = 100%).
export const PUT = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const order = await loadOrder(supabase, params.id);
  await requireRole(supabase, order.factory_id, ["factory_admin", "merchandiser"]);
  const b = await body(req, SetAllocations);

  const { data: draft, error } = await supabase.rpc("set_order_allocations", {
    p_order: order.id,
    p_allocations: b.allocations,
  });
  if (error) throw fromPostgrest(error);

  const from = b.allocations.reduce((m, a) => (a.period_start < m ? a.period_start : m), b.allocations[0].period_start);
  const to = b.allocations.reduce((m, a) => (a.period_end > m ? a.period_end : m), b.allocations[0].period_end);
  const { data: check, error: e2 } = await supabase.rpc("allocation_check", {
    p_factory: order.factory_id,
    p_from: new Date(from).toISOString(),
    p_to: new Date(to).toISOString(),
  });
  if (e2) throw fromPostgrest(e2);

  return { data: draft, allocation_check: check };
});
