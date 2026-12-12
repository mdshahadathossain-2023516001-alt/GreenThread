"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Card } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFactory } from "./FactoryContext";

type Text = {
  id: string; status: "verified" | "rejected"; summary_en: string | null; summary_bn: string | null;
  points: { text: string; source_ref: string }[]; attempts: number; created_at: string;
};

/** AI summary of a passport (plan 3: passport_writer). Shown only once every number
 *  in it has been checked against the payload. */
export function PassportText({ passportId }: { passportId: string }) {
  const { t, i18n } = useTranslation("orders");
  const factory = useFactory();
  const errorText = useErrorText();
  const res = useApi<{ data: Text | null }>(`/api/v1/passports/${passportId}/text`);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "good" | "alert"; text: string } | null>(null);
  const canWrite = factory.isAdmin || factory.isCompliance || factory.has("merchandiser");
  const x = res.data?.data;
  const bn = i18n.language === "bn";

  async function write() {
    setBusy(true);
    setMsg(null);
    try {
      await send(`/api/v1/passports/${passportId}/text`, "POST", {});
      setMsg({ tone: "good", text: t("text.done") });
      res.reload();
    } catch (e) {
      setMsg({ tone: "alert", text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card title={t("text.title")}>
      {!x && <p className="text-sm text-ink-600">{t("text.none")}</p>}
      {x?.status === "rejected" && <p className="rounded-lg bg-ink-50 p-3 text-sm text-ink-800">{t("text.rejected")}</p>}
      {x?.status === "verified" && (
        <div className="space-y-2 text-sm text-ink-800">
          <Badge tone="good">{t("text.verified", { attempts: x.attempts })}</Badge>
          <p lang={bn ? "bn" : "en"}>{bn ? x.summary_bn : x.summary_en}</p>
          {x.points.length > 0 && (
            <>
              <h4 className="font-medium text-ink-900">{t("text.points")}</h4>
              <ul className="list-disc pl-5" lang="en">
                {x.points.map((p) => (
                  <li key={p.source_ref + p.text}>{p.text} <span className="font-mono text-xs text-ink-500">{p.source_ref}</span></li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {msg && <p role="status" className={`mt-3 text-sm ${msg.tone === "good" ? "text-brand-700" : "text-alert-600"}`}>{msg.text}</p>}
      {canWrite && (
        <div className="mt-3">
          <Button onClick={write} disabled={busy}>{busy ? t("text.writing") : x ? t("text.rewrite") : t("text.write")}</Button>
        </div>
      )}
    </Card>
  );
}
