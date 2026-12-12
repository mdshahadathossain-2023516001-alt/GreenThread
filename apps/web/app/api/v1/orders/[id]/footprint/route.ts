import { reportPassport } from "@/lib/passports";
import { prov, sourceShares, val, type Figure } from "@/lib/figure";
import { loadOrder, route } from "@/lib/route";

type Payload = {
  breakdown?: { bucket: string; line_name: string; energy_source: string; unit: string; energy: Figure; kg_co2e: Figure }[];
  energy_by_source?: { energy_source: string; unit: string; energy: Figure; kg_co2e: Figure }[];
  emissions?: { kg_co2e_total?: Figure; kg_co2e_per_piece?: Figure; kg_co2e_lines?: Figure; kg_co2e_shared?: Figure };
  order?: { po_number?: string; product?: string; pieces?: number };
  data_quality?: { score?: number; shares?: Record<string, number>; metered_share?: number; filled_share?: number; estimated_share?: number };
};

// GET /api/v1/orders/{id}/footprint: the order footprint breakdown by line and
// source, read from the passport payload (published, else the latest draft).
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const order = await loadOrder(supabase, params.id);
  const p = await reportPassport(supabase, order.id);
  const pl = (p.payload ?? {}) as Payload;
  const rows = pl.breakdown?.length
    ? pl.breakdown.map((b) => ({ group: b.line_name, bucket: b.bucket === "shared" ? "shared" : "line", energy_source: b.energy_source,
        kg_co2e: val(b.kg_co2e) ?? 0, energy: val(b.energy), unit: b.unit, provenance: prov(b.kg_co2e) }))
    : [
        // passports from before the breakdown existed: lines vs shared, then sources
        { group: "lines", bucket: "lines", energy_source: "all", kg_co2e: val(pl.emissions?.kg_co2e_lines) ?? 0, energy: null, unit: null, provenance: prov(pl.emissions?.kg_co2e_lines) },
        { group: "shared", bucket: "shared", energy_source: "all", kg_co2e: val(pl.emissions?.kg_co2e_shared) ?? 0, energy: null, unit: null, provenance: prov(pl.emissions?.kg_co2e_shared) },
      ];
  return {
    data: {
      order: { id: order.id, po_number: order.po_number, product: order.product, pieces: order.pieces },
      passport: { version: p.version, status: p.status, public_slug: p.public_slug },
      totals: {
        kg_co2e_total: val(pl.emissions?.kg_co2e_total), kg_co2e_per_piece: val(pl.emissions?.kg_co2e_per_piece),
        provenance: { kg_co2e_total: prov(pl.emissions?.kg_co2e_total), kg_co2e_per_piece: prov(pl.emissions?.kg_co2e_per_piece) },
      },
      source_shares: sourceShares(pl.data_quality),
      data_quality: pl.data_quality ?? null,
      by_group_and_source: rows,
      by_source: pl.energy_by_source ?? [],
      detailed: Boolean(pl.breakdown?.length),
    },
    units: { kg_co2e: "kg CO2e" },
  };
});
