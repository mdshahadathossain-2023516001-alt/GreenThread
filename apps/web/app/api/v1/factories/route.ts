import { CreateFactory } from "@greenthread/schema";
import { fromPostgrest, json } from "@/lib/http";
import { body, route } from "@/lib/route";

// POST /api/v1/factories: create a factory; the caller becomes factory_admin.
export const POST = route({ write: true }, async ({ supabase, req }) => {
  const b = await body(req, CreateFactory);
  const { data, error } = await supabase.rpc("create_factory", {
    p_name: b.name,
    p_country: b.country,
    p_city: b.city ?? null,
    p_mib_id: b.mib_id ?? null,
    p_timezone: b.timezone,
  });
  if (error) throw fromPostgrest(error);
  return json({ data }, { status: 201 });
});
