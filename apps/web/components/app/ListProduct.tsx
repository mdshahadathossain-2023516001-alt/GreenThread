"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Badge, Button, Card, ConfirmDialog, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFactory } from "./FactoryContext";
import { LoadError } from "./Status";

/** Whether every buyer sees this product. A factory admin puts it in the catalogue or takes it out. */
export function ListProduct({ orderId, published }: { orderId: string; published: boolean }) {
  const { t } = useTranslation("orders");
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const url = `/api/v1/orders/${orderId}/catalogue`;
  const state = useApi<{ data: { listed: boolean } }>(url);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const listed = state.data?.data.listed ?? false;

  async function change() {
    setBusy(true);
    try {
      await send(url, "PUT", { listed: !listed });
      toast(t(listed ? "catalogue.removed" : "catalogue.added"), "saved");
      state.reload();
    } catch (e) {
      toast(errorText(e), "error");
    } finally {
      setBusy(false);
      setAsking(false);
    }
  }

  return (
    <Card title={t("catalogue.title")} actions={factory.isAdmin && state.data && (listed || published)
      ? <Button variant={listed ? "secondary" : "primary"} disabled={busy} onClick={() => setAsking(true)}>{t(listed ? "catalogue.remove" : "catalogue.add")}</Button> : undefined}>
      {state.error ? <LoadError error={state.error} onRetry={state.reload} /> : (
        <>
          <Badge tone={listed ? "good" : "neutral"}>{t(listed ? "catalogue.on" : "catalogue.off")}</Badge>
          <p className="mt-3 text-sm text-muted">{t(listed || published ? "catalogue.help" : "catalogue.draft")}</p>
        </>
      )}
      <ConfirmDialog open={asking} onClose={() => setAsking(false)} destructive={listed} busy={busy}
        title={t(listed ? "catalogue.remove_title" : "catalogue.add_title")} description={t(listed ? "catalogue.remove_body" : "catalogue.add_body")}
        confirmLabel={t(listed ? "catalogue.remove" : "catalogue.add")} onConfirm={change} />
    </Card>
  );
}
