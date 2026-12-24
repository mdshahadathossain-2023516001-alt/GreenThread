"use client";

import { ENERGY_SOURCES, METER_UNITS } from "@greenthread/schema";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Card, DataTable, Input, ProvenanceBadge, Select, useToast } from "@/components/ui";
import { api, send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";
import { useFactory } from "./FactoryContext";

type Bill = {
  id: string; provider: string | null; period_start: string | null; period_end: string | null; energy_source: string | null;
  quantity: number | null; unit: string | null; cost_bdt: number | null; file_path: string | null;
  extraction_confidence: number | null; extraction_status: string; status: "pending_review" | "approved" | "rejected";
  extracted: { issues?: string[] } | null; created_at: string;
};
type Fields = { provider: string; period_start: string; period_end: string; energy_source: string; quantity: string; unit: string; cost_bdt: string };

const TONE = { pending_review: "warn", approved: "verified", rejected: "alert" } as const;

/** Bills: upload one, then check what was read from it next to the file itself and
 *  approve (its energy then counts in the emissions) or reject it. Uses the
 *  existing bills API: POST to upload (the core service reads it), GET to list,
 *  PATCH to correct and approve or reject, and a signed link to view the file. */
export function BillsPanel() {
  const { t } = useTranslation("uploads");
  const f = useFormat();
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const base = `/api/v1/factories/${factory.id}`;
  const bills = useApi<{ data: Bill[] }>(`${base}/bills?limit=50`);
  const [file, setFile] = useState<File | null>(null);
  const [defer, setDefer] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [open, setOpen] = useState<Bill | null>(null);

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    const form = new FormData();
    form.set("file", file);
    if (defer) form.set("defer", "true");
    setUploading(true);
    try {
      await send(`${base}/bills`, "POST", form);
      toast(t("bills.uploaded"), "saved");
      setFile(null);
      (e.target as HTMLFormElement).reset();
      bills.reload();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setUploading(false);
    }
  }

  const rows = bills.data?.data ?? [];
  return (
    <div className="space-y-6">
      <Card title={t("bills.upload_title")}>
        <p className="-mt-1 mb-4 max-w-2xl text-sm text-muted">{t("bills.upload_help")}</p>
        <form onSubmit={upload} className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <Input label={t("bills.file")} type="file" required accept=".pdf,.png,.jpg,.jpeg,.webp,application/pdf,image/png,image/jpeg,image/webp"
            onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <Button type="submit" loading={uploading} disabled={!file || uploading}>{t("bills.upload")}</Button>
          <label className="flex items-start gap-2 text-sm text-fg-3 sm:col-span-2">
            <input type="checkbox" checked={defer} onChange={(e) => setDefer(e.target.checked)} className="mt-1 size-4 accent-brand-700" />
            {t("bills.defer")}
          </label>
        </form>
      </Card>

      <Card title={t("bills.queue_title")}>
        <DataTable caption={t("bills.queue_title")} loading={bills.loading} rows={rows} rowKey={(r) => r.id}
          empty={<p className="text-sm text-muted">{t("bills.empty")}</p>}
          columns={[
            { key: "period", header: t("bills.period"), render: (r) => r.period_start ? `${f.date(r.period_start)} – ${f.date(r.period_end)}` : "–" },
            // the source sits under the company name, and a long name wraps: status and Review stay on screen
            { key: "provider", header: t("bills.provider"), render: (r) => (
              <span className="block sm:max-w-32 sm:whitespace-normal">
                {r.provider ?? "–"}
                {r.energy_source && <span className="block text-xs text-muted">{t(`common:sources.${r.energy_source}`)}</span>}
              </span>) },
            { key: "qty", header: t("bills.quantity"), numeric: true, render: (r) => r.quantity == null ? "–" : `${f.num(r.quantity)} ${r.unit ? t(`common:units.${r.unit}`) : ""}` },
            { key: "cost", header: t("bills.cost"), numeric: true, render: (r) => f.num(r.cost_bdt) },
            { key: "conf", header: t("bills.confidence"), render: (r) => r.extraction_confidence == null ? "–" : <ProvenanceBadge source="estimated" confidence={r.extraction_confidence} /> },
            { key: "status", header: t("bills.status_col"), render: (r) => r.extraction_status === "queued" && r.status === "pending_review"
                ? <Badge>{t("bills.queued")}</Badge> : <Badge tone={TONE[r.status]}>{t(`bills.status.${r.status}`)}</Badge> },
            { key: "act", header: "", render: (r) => (
              <Button variant="secondary" className="min-h-9" onClick={() => setOpen(r)} aria-label={`${t("bills.review")}: ${r.provider ?? f.date(r.created_at)}`}>{t("bills.review")}</Button>
            ) },
          ]} />
      </Card>

      {open && (
        <BillReview key={open.id} bill={open} onClose={() => setOpen(null)}
          onDone={(ok) => { toast(ok, "saved"); setOpen(null); bills.reload(); }} onError={(e) => toast(errorText(e), "error")} />
      )}
    </div>
  );
}

function BillReview({ bill, onClose, onDone, onError }: {
  bill: Bill; onClose: () => void; onDone: (message: string) => void; onError: (e: unknown) => void;
}) {
  const { t } = useTranslation("uploads");
  const factory = useFactory();
  const [url, setUrl] = useState<string | null>(null);
  const [fileError, setFileError] = useState(false);
  const [busy, setBusy] = useState<null | "approved" | "rejected">(null);
  const [v, setV] = useState<Fields>({
    provider: bill.provider ?? "", period_start: bill.period_start ?? "", period_end: bill.period_end ?? "",
    energy_source: bill.energy_source ?? "", quantity: bill.quantity?.toString() ?? "", unit: bill.unit ?? "", cost_bdt: bill.cost_bdt?.toString() ?? "",
  });
  const locked = bill.status === "approved" || !factory.canEnergy;
  const issues = bill.extracted?.issues ?? [];
  const isPdf = bill.file_path?.endsWith(".pdf");

  useEffect(() => {
    if (!bill.file_path) { setFileError(true); return; }
    api<{ data: { url: string } }>(`/api/v1/bills/${bill.id}/file`).then((r) => setUrl(r.data.url)).catch(() => setFileError(true));
  }, [bill.id, bill.file_path]);

  const set = (k: keyof Fields) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setV((x) => ({ ...x, [k]: e.target.value }));
  async function decide(status: "approved" | "rejected") {
    setBusy(status);
    try {
      // the existing PATCH: corrected fields with the decision
      await send(`/api/v1/bills/${bill.id}`, "PATCH", {
        status, provider: v.provider.trim() || null,
        period_start: v.period_start || undefined, period_end: v.period_end || undefined,
        energy_source: v.energy_source || undefined, quantity: v.quantity ? Number(v.quantity) : undefined,
        unit: v.unit || undefined, cost_bdt: v.cost_bdt === "" ? null : Number(v.cost_bdt),
      });
      onDone(t(status === "approved" ? "bills.approved_toast" : "bills.rejected_toast"));
    } catch (e) {
      onError(e);
    } finally {
      setBusy(null);
    }
  }
  const issueLabel = (code: string) => code.startsWith("unusual_tariff") ? t("bills.issues.unusual_tariff")
    : t(`bills.issues.${code}`, { defaultValue: t("bills.issues.other") });

  return (
    <Card title={t("bills.review_title")} ledger={bill.provider ?? undefined}
      actions={<Button variant="ghost" onClick={onClose}>{t("bills.close")}</Button>}>
      <div className="grid gap-6 lg:grid-cols-2">
        {/* the bill itself, beside what was read from it */}
        <div className="min-w-0">
          <p className="mb-2 text-sm font-medium text-fg-2">{t("bills.file_preview")}</p>
          {url ? (
            <>
              {isPdf
                ? <iframe src={url} title={t("bills.file_preview")} className="h-[28rem] w-full rounded-card border border-line bg-surface" />
                : <img src={url} alt={t("bills.file_preview")} className="max-h-[28rem] w-full rounded-card border border-line bg-surface object-contain" />}
              <a href={url} target="_blank" rel="noreferrer" className="mt-2 inline-block text-sm text-link underline underline-offset-4">{t("bills.open_file")}</a>
            </>
          ) : fileError ? <p className="text-sm text-muted">{t("bills.no_file")}</p>
            : <div className="h-64 animate-pulse rounded-card bg-sunken" aria-hidden="true" />}
        </div>
        <div className="min-w-0 space-y-4">
          <div>
            <p className="text-sm font-medium text-fg-2">{t("bills.issues_title")}</p>
            {issues.length ? (
              <ul className="mt-2 flex flex-wrap gap-2">{issues.map((x) => <li key={x}><Badge tone="warn">{issueLabel(x)}</Badge></li>)}</ul>
            ) : <p className="mt-1 text-sm text-muted">{t("bills.no_issues")}</p>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input className="sm:col-span-2" label={t("bills.provider")} value={v.provider} onChange={set("provider")} disabled={locked} />
            <Input label={t("bills.period_start")} type="date" value={v.period_start} onChange={set("period_start")} disabled={locked} />
            <Input label={t("bills.period_end")} type="date" value={v.period_end} onChange={set("period_end")} disabled={locked} />
            <Select label={t("bills.source")} value={v.energy_source} onChange={set("energy_source")} disabled={locked}>
              <option value="">–</option>
              {ENERGY_SOURCES.map((s) => <option key={s} value={s}>{t(`common:sources.${s}`, { defaultValue: s })}</option>)}
            </Select>
            <Select label={t("bills.unit")} value={v.unit} onChange={set("unit")} disabled={locked}>
              <option value="">–</option>
              {METER_UNITS.map((u) => <option key={u} value={u}>{t(`common:units.${u}`, { defaultValue: u })}</option>)}
            </Select>
            <Input label={t("bills.quantity")} type="number" min="0" step="any" value={v.quantity} onChange={set("quantity")} disabled={locked} />
            <Input label={t("bills.cost")} type="number" min="0" step="any" value={v.cost_bdt} onChange={set("cost_bdt")} disabled={locked} />
          </div>
          {bill.status === "approved" ? <p className="text-sm text-muted">{t("bills.locked")}</p> : factory.canEnergy && (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => decide("approved")} loading={busy === "approved"} disabled={!!busy}>{t("bills.approve")}</Button>
              <Button variant="danger" onClick={() => decide("rejected")} loading={busy === "rejected"} disabled={!!busy}>{t("bills.reject")}</Button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
