import { z } from "zod";
import { fromPostgrest } from "@/lib/http";
import { id, query, requireRole, route } from "@/lib/route";

const AuditQuery = z.object({
  before: z.iso.datetime({ offset: true }).optional(),
  kind: z.enum(["all", "change", "mcp"]).default("all"),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

// GET /api/v1/factories/{id}/audit?before&kind&limit: audit_log entries (data changes)
// and mcp_tool_calls (AI assistant tool calls) for the factory, newest first.
// Factory admins, auditors and compliance officers (RLS on both tables).
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "auditor", "compliance_officer"]);
  const q = query(req, AuditQuery);
  const before = q.before ?? new Date(Date.now() + 60_000).toISOString();

  const changes = q.kind === "mcp" ? { data: [], error: null } : await supabase
    .from("audit_log").select("id, actor_id, action, entity, entity_id, at")
    .eq("factory_id", fid).lt("at", before).order("at", { ascending: false }).limit(q.limit);
  if (changes.error) throw fromPostgrest(changes.error);
  const calls = q.kind === "change" ? { data: [], error: null } : await supabase
    .from("mcp_tool_calls").select("id, user_id, tool, status, duration_ms, input_hash, created_at")
    .eq("factory_id", fid).lt("created_at", before).order("created_at", { ascending: false }).limit(q.limit);
  if (calls.error) throw fromPostgrest(calls.error);

  const rows = [
    ...changes.data.map((c) => ({ kind: "change" as const, id: `a${c.id}`, at: c.at, actor_id: c.actor_id, action: c.action,
      entity: c.entity, entity_id: c.entity_id, status: null, duration_ms: null, input_hash: null })),
    ...calls.data.map((c) => ({ kind: "mcp" as const, id: `m${c.id}`, at: c.created_at, actor_id: c.user_id, action: c.tool,
      entity: null, entity_id: null, status: c.status, duration_ms: c.duration_ms, input_hash: c.input_hash })),
  ].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, q.limit);

  return {
    data: rows,
    next_before: rows.length === q.limit ? rows[rows.length - 1].at : null,
  };
});
