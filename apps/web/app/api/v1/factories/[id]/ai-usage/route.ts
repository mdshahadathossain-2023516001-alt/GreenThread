import { fromPostgrest } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/ai-usage: this month's AI calls and cost by task, and
// the monthly limit (factory admins and compliance officers; RLS on ai_usage).
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "compliance_officer"]);
  const start = new Date(Date.now() + 6 * 3600_000);            // Asia/Dhaka (UTC+6, no DST)
  const monthStart = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1) - 6 * 3600_000).toISOString();
  const [rows, budget, spent] = await Promise.all([
    supabase.from("ai_usage").select("task, model, outcome, cost_usd, batch, cached_result, input_tokens, output_tokens, cache_read_tokens")
      .eq("factory_id", fid).gte("created_at", monthStart).limit(10_000),
    supabase.from("ai_budgets").select("monthly_limit_usd").eq("factory_id", fid).maybeSingle(),
    supabase.rpc("ai_spend", { p_factory: fid }),
  ]);
  if (rows.error) throw fromPostgrest(rows.error);
  if (budget.error) throw fromPostgrest(budget.error);
  if (spent.error) throw fromPostgrest(spent.error);
  const byTask = new Map<string, { task: string; calls: number; cost_usd: number; cache_hits: number; batched: number; blocked: number;
    cache_read_tokens: number; input_tokens: number }>();
  for (const r of rows.data) {
    const t = byTask.get(r.task) ?? { task: r.task, calls: 0, cost_usd: 0, cache_hits: 0, batched: 0, blocked: 0, cache_read_tokens: 0, input_tokens: 0 };
    if (r.outcome === "budget_blocked") t.blocked += 1;
    else if (r.cached_result) t.cache_hits += 1;
    else t.calls += 1;
    if (r.batch) t.batched += 1;
    t.cost_usd += Number(r.cost_usd);
    t.cache_read_tokens += r.cache_read_tokens;
    t.input_tokens += r.input_tokens;
    byTask.set(r.task, t);
  }
  return {
    data: {
      month_start: monthStart,
      spent_usd: Number(spent.data ?? 0),
      // null: the platform default applies (AI_MONTHLY_BUDGET_USD in the core service)
      limit_usd: budget.data ? Number(budget.data.monthly_limit_usd) : null,
      tasks: [...byTask.values()].sort((a, b) => b.cost_usd - a.cost_usd),
    },
  };
});
