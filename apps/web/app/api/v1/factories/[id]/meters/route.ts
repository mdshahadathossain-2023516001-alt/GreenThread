import { createHash, randomBytes } from "node:crypto";
import { Pagination, RegisterMeter } from "@greenthread/schema";
import { afterCursorFilter, decodeCursor, fromPostgrest, json, page } from "@/lib/http";
import { body, id, query, requireRole, route } from "@/lib/route";

// GET /api/v1/factories/{id}/meters
export const GET = route<{ id: string }>({}, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin", "energy_manager", "auditor"]);
  const q = query(req, Pagination);
  let sel = supabase.from("meters").select("*").eq("factory_id", fid);
  const c = decodeCursor(q.cursor);
  if (c) sel = sel.or(afterCursorFilter("created_at", "asc", c));
  const { data, error } = await sel.order("created_at").order("id").limit(q.limit + 1);
  if (error) throw fromPostgrest(error);
  return page(data, q.limit, "created_at");
});

// POST /api/v1/factories/{id}/meters: register a meter. The gateway token is
// returned once; only its SHA-256 is stored.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const b = await body(req, RegisterMeter);
  const token = "gt_" + randomBytes(32).toString("base64url");
  const { data, error } = await supabase.rpc("register_meter", {
    p_factory: fid,
    p_name: b.name,
    p_energy_source: b.energy_source,
    p_unit: b.unit,
    p_token_hash: createHash("sha256").update(token).digest("hex"),
    p_line: b.line_id ?? null,
    p_device_id: b.device_id ?? null,
    p_max_per_minute: b.max_per_minute,
  });
  if (error) throw fromPostgrest(error);
  return json(
    {
      data,
      gateway_token: token,
      mqtt_topic: `gt/${fid}/${data.id}`,
      note: "Store this token in the gateway now. It is not shown again; rotate it if it is lost.",
    },
    { status: 201 },
  );
});
