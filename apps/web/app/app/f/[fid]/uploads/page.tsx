"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFactory } from "@/components/app/FactoryContext";
import { BillsPanel } from "@/components/app/BillsPanel";
import { Badge, Button, Card, DataTable, EmptyState, Stepper, Tabs } from "@/components/ui";
import { FIELD, FIELD_BORDER, FOCUS } from "@/components/ui/styles";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Kind = "readings" | "production";
type Preview = { kind: "csv" | "xlsx"; columns: string[]; row_count: number; rows: (string | null)[][] };
type Meter = { id: string; name: string; unit: string };
type Result = { accepted: number; rejected: number; duplicates?: number; errors: { row?: number; reason: string; value?: unknown }[] };

const input = `mt-1 ${FIELD} ${FIELD_BORDER.normal}`;
const UNITS = ["kWh", "Wh", "MWh", "m3", "ft3", "L", "gal", "kg"];

/** Upload meter readings or production logs from CSV or Excel, with one column-mapping step. */
export default function Uploads() {
  const { t } = useTranslation("uploads");
  const f = useFormat();
  const factory = useFactory();
  const errorText = useErrorText();
  const base = `/api/v1/factories/${factory.id}`;
  const meters = useApi<{ data: Meter[] }>(factory.canEnergy ? `${base}/meters?limit=200` : null);
  const [kind, setKind] = useState<Kind>("readings");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [map, setMap] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  if (!factory.canEnergy) return <EmptyState title={t("no_access")} />;

  async function choose(fl: File | null) {
    setFile(fl);
    setPreview(null);
    setResult(null);
    setError(null);
    setMap({});
    if (!fl) return;
    const form = new FormData();
    form.set("file", fl);
    setBusy(true);
    try {
      const r = await send<{ data: Preview }>(`${base}/uploads/preview`, "POST", form);
      setPreview(r.data);
      // guess obvious columns by name
      const guess = (re: RegExp) => r.data.columns.find((c) => re.test(c)) ?? "";
      setMap({
        timestamp_column: guess(/time|date|when/i), value_column: guess(/kwh|value|energy|reading|m3|litre|liter/i),
        date_column: guess(/date|day/i), line_column: guess(/line/i), shift_column: guess(/shift/i),
        pieces_column: guess(/piece|qty|quantity|batch|output/i), machine_hours_column: guess(/hour/i),
        order_column: guess(/po|order/i),
      });
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    const pick = (keys: string[]) => Object.fromEntries(keys.filter((k) => map[k]).map((k) => [k, map[k]]));
    const mapping = kind === "readings"
      ? {
          ...pick(["timestamp_column", "value_column", "meter_id", "meter_column", "unit", "timestamp_format"]),
          ...(map.interval_minutes ? { interval_minutes: Number(map.interval_minutes) } : {}),
          cumulative: map.cumulative === "yes",
        }
      : pick(["date_column", "line_column", "shift_column", "pieces_column", "machine_hours_column", "order_column", "date_format"]);
    const form = new FormData();
    form.set("file", file);
    form.set("mapping", JSON.stringify(mapping));
    setBusy(true);
    setError(null);
    try {
      const r = await send<{ data: Result }>(`${base}/uploads/${kind === "readings" ? "csv" : "production"}`, "POST", form);
      setResult(r.data);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const column = (key: string, label: string, optional = false) => (
    <label key={key} className="text-sm font-medium text-ink-800">{label}
      <select value={map[key] ?? ""} onChange={(e) => setMap((m) => ({ ...m, [key]: e.target.value }))} required={!optional} className={input}>
        <option value="">{optional ? t("not_in_file") : t("choose_column")}</option>
        {preview?.columns.map((c) => <option key={c} value={c}>{c}</option>)}
      </select>
    </label>
  );

  return (
    <div className="space-y-4">
      <div>
        <h2 className="font-display text-h2 font-medium text-brand-900">{t("title")}</h2>
        <p className="text-sm text-ink-600">{t("subtitle")}</p>
      </div>
      <Tabs label={t("tabs.label")} items={[{ id: "bills", label: t("tabs.bills"), content: <BillsPanel /> }, { id: "data", label: t("tabs.data"), content: (
      <div className="space-y-4">
      {/* where the upload stands: from the page's own state */}
      <Stepper label={t("steps.label")} steps={[
        { key: "file", label: t("steps.file"), state: preview ? "done" : "current" },
        { key: "map", label: t("steps.map"), state: result ? "done" : preview ? "current" : "upcoming" },
        { key: "result", label: t("steps.result"), state: result ? (result.rejected ? "error" : "done") : "upcoming" },
      ]} />
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <div role="group" aria-label={t("kind")} className="inline-flex rounded-card border border-ink-200 bg-white p-0.5">
            {(["readings", "production"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => { setKind(k); setResult(null); }}
                className={`min-h-9 rounded-[6px] px-3 text-sm transition-colors ${FOCUS} ${kind === k ? "bg-brand-700 font-medium text-white" : "text-ink-700 hover:bg-cotton"}`}>
                {t(`kinds.${k}`)}
              </button>
            ))}
          </div>
          <label className="text-sm font-medium text-ink-800">{t("file")}
            <input type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              onChange={(e) => choose(e.target.files?.[0] ?? null)} className={input} />
          </label>
        </div>
        {error && <p role="alert" className="mt-3 rounded-card border border-alert-100 bg-alert-50 p-3 text-sm text-alert-700">{error}</p>}
      </Card>

      {preview && (
        <Card title={t("preview", { rows: f.num(preview.row_count), kind: preview.kind.toUpperCase() })}>
          <DataTable
            caption={t("preview_caption")}
            rows={preview.rows.map((r, i) => ({ i, r }))}
            rowKey={(x) => String(x.i)}
            columns={preview.columns.map((c, j) => ({ key: c, header: c, render: (x: { r: (string | null)[] }) => x.r[j] ?? "" }))}
          />
        </Card>
      )}

      {preview && (
        <Card title={t("mapping")}>
          <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
            {kind === "readings" ? (
              <>
                {column("timestamp_column", t("timestamp_column"))}
                {column("value_column", t("value_column"))}
                <label className="text-sm font-medium text-ink-800">{t("meter")}
                  <select value={map.meter_id ?? ""} onChange={(e) => setMap((m) => ({ ...m, meter_id: e.target.value }))} className={input}>
                    <option value="">{t("meter_from_column")}</option>
                    {(meters.data?.data ?? []).map((m) => <option key={m.id} value={m.id}>{m.name} ({t(`common:units.${m.unit}`)})</option>)}
                  </select>
                </label>
                {!map.meter_id && column("meter_column", t("meter_column"))}
                <label className="text-sm font-medium text-ink-800">{t("unit")}
                  <select value={map.unit ?? ""} onChange={(e) => setMap((m) => ({ ...m, unit: e.target.value }))} className={input}>
                    <option value="">{t("unit_of_meter")}</option>
                    {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                  </select>
                </label>
                <label className="text-sm font-medium text-ink-800">{t("interval")}
                  <input type="number" min={1} max={1440} value={map.interval_minutes ?? ""} placeholder={t("interval_auto")}
                    onChange={(e) => setMap((m) => ({ ...m, interval_minutes: e.target.value }))} className={input} />
                </label>
                <label className="flex items-center gap-2 text-sm text-ink-800 sm:col-span-3">
                  <input type="checkbox" checked={map.cumulative === "yes"} onChange={(e) => setMap((m) => ({ ...m, cumulative: e.target.checked ? "yes" : "" }))} className="h-4 w-4" />
                  {t("cumulative")}
                </label>
              </>
            ) : (
              <>
                {column("date_column", t("date_column"))}
                {column("line_column", t("line_column"))}
                {column("shift_column", t("shift_column"), true)}
                {column("pieces_column", t("pieces_column"))}
                {column("machine_hours_column", t("hours_column"))}
                {column("order_column", t("order_column"), true)}
              </>
            )}
            <div className="sm:col-span-3"><Button type="submit" disabled={busy}>{busy ? t("uploading") : t("upload")}</Button></div>
          </form>
        </Card>
      )}

      {result && (
        <Card title={t("result")}>
          <div className="flex flex-wrap gap-2">
            <Badge tone="good">{t("accepted", { n: f.num(result.accepted) })}</Badge>
            {result.duplicates ? <Badge>{t("duplicates", { n: f.num(result.duplicates) })}</Badge> : null}
            <Badge tone={result.rejected ? "warn" : "neutral"}>{t("rejected", { n: f.num(result.rejected) })}</Badge>
          </div>
          {result.errors.length > 0 && (
            <div className="mt-3">
              <DataTable
                caption={t("errors")}
                rows={result.errors}
                rowKey={(r, i) => `${r.row}-${i}`}
                columns={[
                  { key: "row", header: t("row"), numeric: true, render: (r) => (r.row == null ? "–" : f.num(r.row)) },
                  { key: "reason", header: t("reason"), render: (r) => t(`reasons.${r.reason}`, { defaultValue: r.reason }) },
                ]}
              />
            </div>
          )}
        </Card>
      )}
      </div>
      ) }]} />
    </div>
  );
}
