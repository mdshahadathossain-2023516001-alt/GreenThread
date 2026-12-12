// Passport figures. Payload v1 (plan 1) stores bare numbers; payload v2 (plan 3)
// stores every carbon and energy figure as {value, source_type, confidence,
// source_ref, factor_id}. Readers use these helpers so both formats keep working:
// passports already published as v1 stay readable and verifiable.

export type SourceType = "measured" | "bill" | "estimated" | "simulated";
export const SOURCE_TYPES: SourceType[] = ["measured", "bill", "estimated", "simulated"];

export type Provenance = {
  value: number;
  source_type?: SourceType;
  confidence?: number;
  source_ref?: string;
  factor_id?: string;
  factor_ids?: string[];
};
export type Figure = number | Provenance | null | undefined;

export function val(x: Figure): number | null {
  if (x == null) return null;
  if (typeof x === "number") return x;
  return typeof x.value === "number" ? x.value : Number(x.value);
}

export function prov(x: Figure): Provenance | null {
  if (x == null || typeof x === "number") return null;
  return x;
}

type DataQuality = {
  score?: number;
  shares?: Partial<Record<SourceType, number>>;
  metered_share?: number;
  filled_share?: number;
  estimated_share?: number;
} | null | undefined;

/** Share of the footprint by source type, from a v2 or v1 data_quality block.
 *  (v1 "estimated_share" meant bills and "filled_share" meant gap-filled.) */
export function sourceShares(dq: DataQuality): Record<SourceType, number> {
  if (dq?.shares) {
    return { measured: dq.shares.measured ?? 0, bill: dq.shares.bill ?? 0, estimated: dq.shares.estimated ?? 0, simulated: dq.shares.simulated ?? 0 };
  }
  return { measured: dq?.metered_share ?? 0, bill: dq?.estimated_share ?? 0, estimated: dq?.filled_share ?? 0, simulated: 0 };
}

/** The weakest source type that contributes (a total is never stronger than its parts). */
export function weakest(shares: Record<SourceType, number>): SourceType {
  if (shares.simulated > 0) return "simulated";
  if (shares.estimated > 0) return "estimated";
  if (shares.bill > 0) return "bill";
  return "measured";
}
