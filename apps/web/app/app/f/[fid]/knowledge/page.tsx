"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { KB_TOPICS } from "@greenthread/schema";
import { useFactory } from "@/components/app/FactoryContext";
import { LoadError } from "@/components/app/Status";
import { Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, Input, Select, useToast } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Doc = {
  id: string; title: string; source_url: string | null; doc_type: string; language: string; status: string;
  chunk_count: number; error: string | null; uploaded_at: string; shared: boolean;
  topics: string[] | null; year: number | null; version: string | null;
};

const DOC_TYPES = ["buyer_code", "internal", "standard", "regulation"] as const;

/** The documents the compliance assistant answers from; factory admins add and delete their own. */
export default function Knowledge() {
  const { t } = useTranslation("knowledge");
  const fmt = useFormat();
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const docs = useApi<{ data: Doc[] }>(`/api/v1/factories/${factory.id}/kb/documents`);
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<Doc | null>(null);
  const [removing, setRemoving] = useState(false);

  async function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    if (!(form.get("file") as File)?.size) form.delete("file");
    if (!form.get("url")) form.delete("url");
    setBusy(true);
    try {
      const r = await send<{ data: { chunks: number } }>(`/api/v1/factories/${factory.id}/kb/documents`, "POST", form);
      toast(t("uploaded", { chunks: fmt.num(r.data.chunks) }), "saved");
      formEl.reset();
      docs.reload();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!deleting) return;
    setRemoving(true);
    try {
      await send(`/api/v1/kb/documents/${deleting.id}`, "DELETE");
      toast(t("deleted"), "saved");
      setDeleting(null);
      docs.reload();
    } catch (err) {
      toast(errorText(err), "error");
    } finally {
      setRemoving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-h2 font-medium text-brand-900">{t("title")}</h2>
        <p className="text-sm text-ink-600">{t("subtitle")}</p>
      </div>
      {factory.isAdmin && (
        <Card title={t("upload_title")}>
          <form onSubmit={upload} className="grid gap-4 sm:grid-cols-2">
            <Input className="sm:col-span-2" label={t("doc_title")} name="title" required maxLength={300} />
            <Select label={t("doc_type")} name="doc_type" defaultValue="buyer_code">
              {DOC_TYPES.map((d) => <option key={d} value={d}>{t(`types.${d}`)}</option>)}
            </Select>
            <Select label={t("language")} name="language" defaultValue="en">
              <option value="en">{t("common:languages.en")}</option>
              <option value="bn">{t("common:languages.bn")}</option>
            </Select>
            <fieldset className="sm:col-span-2">
              <legend className="text-sm font-medium text-ink-800">{t("topics")}</legend>
              <p className="text-xs text-ink-600">{t("topics_hint")}</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {KB_TOPICS.map((k) => (
                  <label key={k} className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-ink-200 bg-white px-3 py-1 text-sm text-ink-800 has-[:checked]:border-brand-500 has-[:checked]:bg-brand-50 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-brand-500">
                    <input type="checkbox" name="topics" value={k} className="size-3.5 accent-brand-700" /> {t(`topic_names.${k}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            <Input label={t("year")} name="year" type="number" min={1900} max={2100} inputMode="numeric" />
            <Input label={t("file")} name="file" type="file" accept=".pdf,.txt,.md,.html,application/pdf,text/plain,text/markdown,text/html" />
            <Input className="sm:col-span-2" label={t("or_url")} name="url" type="url" placeholder="https://" />
            <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
              <Button type="submit" loading={busy}>{busy ? t("indexing") : t("upload")}</Button>
              <p className="text-xs text-ink-600">{t("upload_hint")}</p>
            </div>
          </form>
        </Card>
      )}
      <Card title={t("documents")}>
        {docs.error && <LoadError error={docs.error} onRetry={docs.reload} />}
        <DataTable
          caption={t("documents")}
          loading={docs.loading}
          rows={docs.data?.data ?? []}
          rowKey={(r) => r.id}
          empty={<EmptyState title={t("empty")} body={factory.isAdmin ? t("empty_admin") : t("empty_viewer")} />}
          columns={[
            { key: "title", header: t("doc_title"), render: (r) => (
              <span className="block max-w-xs whitespace-normal">
                {r.source_url ? <a href={r.source_url} target="_blank" rel="noopener noreferrer" className="font-medium text-brand-800 underline underline-offset-4">{r.title}</a>
                  : <span className="font-medium text-ink-900">{r.title}</span>}
                <span className="block text-xs text-ink-500">{t(`types.${r.doc_type}`)}{r.year ? ` · ${fmt.digits(String(r.year))}` : ""}{r.version ? ` · ${r.version}` : ""}</span>
              </span>
            ) },
            { key: "topics", header: t("topics"), render: (r) => (
              <span className="flex max-w-xs flex-wrap gap-1">{(r.topics ?? []).map((k) => <Badge key={k}>{t(`topic_names.${k}`)}</Badge>)}</span>
            ) },
            { key: "scope", header: t("scope"), render: (r) => <Badge tone={r.shared ? "neutral" : "good"}>{r.shared ? t("shared") : t("factory_only")}</Badge> },
            { key: "status", header: t("status"), render: (r) => (
              <Badge tone={r.status === "ready" ? "good" : r.status === "failed" ? "alert" : "warn"}>{t(`statuses.${r.status}`)}</Badge>) },
            { key: "chunks", header: t("passages"), numeric: true, render: (r) => fmt.num(r.chunk_count) },
            { key: "date", header: t("added"), render: (r) => fmt.date(r.uploaded_at) },
            { key: "x", header: "", render: (r) => (factory.isAdmin && !r.shared
              ? <Button variant="ghost" className="min-h-9 text-alert-700 hover:bg-alert-50" onClick={() => setDeleting(r)}>{t("delete")}</Button> : null) },
          ]}
        />
      </Card>
      <ConfirmDialog open={!!deleting} onClose={() => setDeleting(null)} onConfirm={remove} busy={removing} destructive
        title={deleting ? t("confirm_delete", { title: deleting.title }) : ""} description={t("delete_body")} confirmLabel={t("delete")} />
    </div>
  );
}
