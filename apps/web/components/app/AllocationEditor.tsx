"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, Input, Select, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { nextDay, zonedMidnight } from "@/lib/zoned";
import { useFactory } from "./FactoryContext";

type Line = { id: string; name: string };
type Row = { line_id: string; start: string; end: string; hours: string };
type Saved = { data: { version: number } | null; allocation_check: { bucket: string; ok: boolean }[] | null };


/** "Set allocations": the lines an order ran on, each with its period and machine-
 *  hours, sent to the existing PUT /api/v1/orders/{id}/allocations. That replaces
 *  earlier allocations and returns the new draft passport and the allocation check.
 *  For factory admins and merchandisers (the route's rule). */
export function AllocationEditor({ orderId, defaultStart, defaultEnd, onSaved, label, variant = "secondary" }: {
  orderId: string; defaultStart?: string; defaultEnd?: string; onSaved: () => void; label?: string; variant?: "primary" | "secondary";
}) {
  const { t } = useTranslation("orders");
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const lines = useApi<{ data: Line[] }>(open ? `/api/v1/factories/${factory.id}/lines?limit=100` : null);
  const blank = (): Row => ({ line_id: "", start: defaultStart ?? "", end: defaultEnd ?? "", hours: "" });
  const [rows, setRows] = useState<Row[]>([blank()]);
  if (!factory.canSubmit) return null;

  const valid = rows.length > 0 && rows.every((r) => r.line_id && r.start && r.end && r.end >= r.start && Number(r.hours) > 0);
  const edit = (i: number, k: keyof Row) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, [k]: e.target.value } : r)));

  async function save() {
    setBusy(true);
    try {
      const out = await send<Saved>(`/api/v1/orders/${orderId}/allocations`, "PUT", {
        allocations: rows.map((r) => ({
          line_id: r.line_id,
          period_start: zonedMidnight(r.start, factory.timezone),
          period_end: zonedMidnight(nextDay(r.end), factory.timezone),   // through the end of the last day
          machine_hours: Number(r.hours),
        })),
      });
      const notOk = (out.allocation_check ?? []).filter((c) => c.bucket === "line" && !c.ok).length;
      toast(t("alloc.saved", { v: out.data?.version ?? 1 }), "saved");
      if (notOk) toast(t("alloc.check_warning", { count: notOk }), "info");
      setOpen(false);
      onSaved();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Button variant={variant} onClick={() => { setRows([blank()]); setOpen(true); }}>{label ?? t("alloc.set")}</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={t("alloc.title")} description={t("alloc.body")}
        actions={<>
          <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>{t("common:dialog.cancel")}</Button>
          <Button onClick={save} loading={busy} disabled={!valid || busy}>{t("alloc.save")}</Button>
        </>}>
        <ol className="space-y-4">
          {rows.map((r, i) => (
            <li key={i} className="grid gap-3 rounded-card border border-ink-200 p-3 sm:grid-cols-2">
              <Select className="sm:col-span-2" label={t("alloc.line")} value={r.line_id} onChange={edit(i, "line_id")} loading={lines.loading}>
                <option value="">–</option>
                {(lines.data?.data ?? []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </Select>
              <Input label={t("alloc.start")} type="date" value={r.start} onChange={edit(i, "start")} />
              <Input label={t("alloc.end")} type="date" value={r.end} min={r.start || undefined} onChange={edit(i, "end")} />
              <Input label={t("alloc.hours")} type="number" min="0" step="0.01" inputMode="decimal" value={r.hours} onChange={edit(i, "hours")} />
              {rows.length > 1 && (
                <div className="flex items-end">
                  <Button variant="ghost" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>{t("alloc.remove")}</Button>
                </div>
              )}
            </li>
          ))}
        </ol>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <Button variant="ghost" onClick={() => setRows((rs) => [...rs, blank()])}>{t("alloc.add")}</Button>
          {!valid && <p className="text-xs text-ink-600">{t("alloc.invalid")}</p>}
        </div>
      </Dialog>
    </>
  );
}
