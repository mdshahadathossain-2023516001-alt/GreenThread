"use client";

import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Skeleton, type BadgeTone } from "@/components/ui";
import { ClientApiError, api } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Status = "draft" | "in_review" | "approved" | "rejected" | "published" | "superseded";
type Summary = { status: Status | "none"; version?: number; perPiece?: number | null };

// one request per order however many cells show it (the order's existing footprint),
// kept for 30 s so a passport published a moment ago shows its new state
const cache = new Map<string, { at: number; p: Promise<Summary> }>();
const TTL = 30_000;
function summary(orderId: string): Promise<Summary> {
  const hit = cache.get(orderId);
  let p = hit && Date.now() - hit.at < TTL ? hit.p : undefined;
  if (!p) {
    p = api<{ data: { passport: { status: Status; version: number }; totals: { kg_co2e_per_piece?: number } } }>(`/api/v1/orders/${orderId}/footprint`)
      .then((r) => ({ status: r.data.passport.status, version: r.data.passport.version, perPiece: r.data.totals.kg_co2e_per_piece ?? null }))
      .catch((e) => {
        cache.delete(orderId);   // try again next time
        if (e instanceof ClientApiError && e.code === "no_passport") return { status: "none" as const };
        throw e;
      });
    cache.set(orderId, { at: Date.now(), p });
  }
  return p;
}

function useSummary(orderId: string) {
  const [s, setS] = useState<Summary | null | "error">(null);
  useEffect(() => {
    let live = true;
    summary(orderId).then((x) => live && setS(x)).catch(() => live && setS("error"));
    return () => { live = false; };
  }, [orderId]);
  return s;
}

const TONE: Record<Status | "none", BadgeTone> = {
  draft: "warn", in_review: "warn", approved: "good", rejected: "alert", published: "verified", superseded: "neutral", none: "warn",
};

/** The order's passport state, as a chip: published is the saffron "verified" one. */
export function OrderPassportCell({ orderId }: { orderId: string }) {
  const { t } = useTranslation("orders");
  const f = useFormat();
  const s = useSummary(orderId);
  if (s === null) return <Skeleton className="h-5 w-24" />;
  if (s === "error") return <span className="text-ink-500">–</span>;
  return <Badge tone={TONE[s.status]}>{s.status === "none" ? t("alloc.none_yet") : `${t(`status.${s.status}`)} · ${t("version", { v: f.num(s.version) })}`}</Badge>;
}

/** The order's kg CO2e per piece, from its passport. */
export function OrderPerPieceCell({ orderId }: { orderId: string }) {
  const f = useFormat();
  const s = useSummary(orderId);
  if (s === null) return <Skeleton className="ml-auto h-4 w-12" />;
  return <>{s === "error" || s.status === "none" ? "–" : f.num(s.perPiece, 3)}</>;
}
