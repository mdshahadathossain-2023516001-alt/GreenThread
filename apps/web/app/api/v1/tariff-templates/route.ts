import { fromPostgrest } from "@/lib/http";
import { route } from "@/lib/route";

// GET /api/v1/tariff-templates: BERC time-of-use tariffs entered by the team from the
// published tariff order (supabase/seeds/tariff_templates.csv), newest first.
export const GET = route({}, async ({ supabase }) => {
  const { data, error } = await supabase
    .from("tariff_templates")
    .select("id, name, customer_class, peak_start, peak_end, peak_rate, offpeak_rate, demand_charge, effective_from, source_url")
    .order("effective_from", { ascending: false })
    .limit(100);
  if (error) throw fromPostgrest(error);
  return { data };
});
