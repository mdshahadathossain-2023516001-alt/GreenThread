import { fromPostgrest } from "@/lib/http";
import { route } from "@/lib/route";

// GET /api/v1/tariff-templates: BERC retail tariff classes entered by the team from the
// published tariff notification (supabase/seed_tariffs.sql), newest first.
export const GET = route({}, async ({ supabase }) => {
  const { data, error } = await supabase
    .from("tariff_templates")
    .select("id, name, customer_class, class_code, voltage_level, min_load_kw, max_load_kw, peak_start, peak_end, peak_rate, " +
      "offpeak_rate, flat_rate, demand_charge, demand_basis, effective_from, source_url, source_reference")
    .order("effective_from", { ascending: false })
    .order("min_load_kw", { ascending: true, nullsFirst: false })
    .limit(100);
  if (error) throw fromPostgrest(error);
  return { data };
});
