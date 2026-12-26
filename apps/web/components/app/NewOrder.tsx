"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button, Dialog, Input, useToast } from "@/components/ui";
import { ClientApiError, send, useErrorText } from "@/lib/api-client";
import { EMPTY_ORDER, orderBody, orderProblems, PIECES_MAX, PO_MAX, PRODUCT_MAX, type OrderField, type OrderForm } from "@/lib/new-order";
import { useFactory } from "./FactoryContext";

/** "New order": the order's PO number, product, pieces and production dates, sent to the
 *  existing POST /api/v1/factories/{id}/orders. It then opens the order, where the next
 *  step is "Set allocations". For factory admins and merchandisers (the route's rule). */
export function NewOrder() {
  const { t } = useTranslation("orders");
  const factory = useFactory();
  const router = useRouter();
  const toast = useToast();
  const errorText = useErrorText();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<OrderForm>(EMPTY_ORDER);
  const [tried, setTried] = useState(false);
  const [refused, setRefused] = useState<{ field?: OrderField; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);        // a second click before the button is disabled
  if (!factory.canSubmit) return null;

  const problems = orderProblems(form);
  const errorOf = (k: OrderField) =>
    refused?.field === k ? refused.text : tried && problems[k] ? t(`create.errors.${problems[k]}`) : undefined;
  const field = (k: OrderField) => ({
    value: form[k], error: errorOf(k), required: true, disabled: busy,
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
      setRefused(null);
      setForm((f) => ({ ...f, [k]: e.target.value }));
    },
  });

  function start() {
    setForm(EMPTY_ORDER);
    setTried(false);
    setRefused(null);
    setOpen(true);
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    if (sending.current || Object.keys(problems).length > 0) return;
    sending.current = true;
    setBusy(true);
    setRefused(null);
    try {
      const { data } = await send<{ data: { id: string } }>(`/api/v1/factories/${factory.id}/orders`, "POST", orderBody(form));
      toast(t("create.done"), "saved");
      setOpen(false);
      router.push(`/app/f/${factory.id}/orders/${data.id}`);
    } catch (err) {
      const taken = err instanceof ClientApiError && err.code === "conflict";
      setRefused(taken ? { field: "po_number", text: t("create.errors.taken") } : { text: errorText(err) });
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <>
      <Button onClick={start}>{t("create.open")}</Button>
      <Dialog open={open} onClose={() => { if (!busy) setOpen(false); }} title={t("create.title")} description={t("create.body")}
        actions={<>
          <Button variant="secondary" onClick={() => setOpen(false)} disabled={busy}>{t("common:dialog.cancel")}</Button>
          <Button type="submit" form={formId} loading={busy} disabled={busy}>{t("create.save")}</Button>
        </>}>
        <form id={formId} onSubmit={create} noValidate className="grid gap-3 sm:grid-cols-2">
          <Input className="sm:col-span-2" label={t("po_number")} maxLength={PO_MAX} autoComplete="off" autoFocus {...field("po_number")} />
          <Input className="sm:col-span-2" label={t("product")} maxLength={PRODUCT_MAX} autoComplete="off" {...field("product")} />
          <Input className="sm:col-span-2" label={t("pieces")} type="number" min="1" max={PIECES_MAX} step="1" inputMode="numeric" {...field("pieces")} />
          <Input label={t("create.start")} type="date" {...field("start_date")} />
          <Input label={t("create.end")} type="date" min={form.start_date || undefined} {...field("end_date")} />
        </form>
        {refused && !refused.field && <p role="alert" className="mt-3 text-sm text-on-alert-2">{refused.text}</p>}
      </Dialog>
    </>
  );
}
