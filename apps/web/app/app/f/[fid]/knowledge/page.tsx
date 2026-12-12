"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { KB_TOPICS } from "@greenthread/schema";
import { useFactory } from "@/components/app/FactoryContext";
import { Loading, LoadError } from "@/components/app/Status";
import { Badge, Button, Card, DataTable, EmptyState } from "@/components/ui";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Doc = {
  id: string; title: string; source_url: string | null; doc_type: string; language: string; status: string;
  chunk_count: number; error: string | null; uploaded_at: string; shared: boolean;
  topics: string[] | null; year: number | null; version: string | null;
};

const DOC_TYPES = ["buyer_code", "internal", "standard", "regulation"] as const;
const input = "mt-1 block w-full rounded-lg border border-ink-300 px-3 py-2 text-base focus:border-brand-500 focus:outline-none";

export default function Knowledge() {
  const { t } = useTranslation("knowledge");
  const fmt = useFormat();
  const factory = useFactory();
  const docs = useApi<{ data: Doc[] }>(`/api/v1/factories/${factory.id}/kb/documents`);
  const [busy, setBusy] = useState(false);
  const errorText = useErrorText();
  const [msg, setMsg] = useState<{ tone: "good" | "alert"; text: string } | null>(null);

  async function upload(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    if (!(form.get("file") as File)?.size) form.delete("file");
    if (!form.get("url")) form.delete("url");
    setBusy(true);
    setMsg(null);
    try {
      const r = await send<{ data: { chunks: number } }>(`/api/v1/factories/${factory.id}/kb/documents`, "POST", form);
      setMsg({ tone: "good", text: t("uploaded", { chunks: fmt.num(r.data.chunks) }) });
      (e.target as HTMLFormElement).reset();
      docs.reload();
    } catch (err) {
      setMsg({ tone: "alert", text: errorText(err) });
    } finally {
      setBusy(false);
    }
  }

  async function remove(d: Doc) {
    if (!window.confirm(t("confirm_delete", { title: d.title }))) return;
    try {
      await send(`/api/v1/kb/documents/${d.id}`, "DELETE");
      docs.reload();
    } catch (err) {
      setMsg({ tone: "alert", text: errorText(err) });
    }
  }

  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <p className="text-sm text-ink-600">{t("subtitle")}</p>
      </div>
      {factory.isAdmin && (
        <Card title={t("upload_title")}>
          <form onSubmit={upload} className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm font-medium text-ink-800 sm:col-span-2">{t("doc_title")}
              <input name="title" required maxLength={300} className={input} />
            </label>
            <label className="text-sm font-medium text-ink-800">{t("doc_type")}
              <select name="doc_type" className={input} defaultValue="buyer_code">
                {DOC_TYPES.map((d) => <option key={d} value={d}>{t(`types.${d}`)}</option>)}
              </select>
            </label>
            <label className="text-sm font-medium text-ink-800">{t("language")}
              <select name="language" className={input} defaultValue="en">
                <option value="en">{t("common:languages.en")}</option>
                <option value="bn">{t("common:languages.bn")}</option>
              </select>
            </label>
            <fieldset className="text-sm text-ink-800 sm:col-span-2">
              <legend className="font-medium">{t("topics")}</legend>
              <p className="text-xs text-ink-500">{t("topics_hint")}</p>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                {KB_TOPICS.map((k) => (
                  <label key={k} className="inline-flex items-center gap-1">
                    <input type="checkbox" name="topics" value={k} /> {t(`topic_names.${k}`)}
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="text-sm font-medium text-ink-800">{t("year")}
              <input name="year" type="number" min={1900} max={2100} inputMode="numeric" className={input} />
            </label>
            <label className="text-sm font-medium text-ink-800">{t("file")}
              <input name="file" type="file" accept=".pdf,.txt,.md,.html,application/pdf,text/plain,text/markdown,text/html" className={input} />
            </label>
            <label className="text-sm font-medium text-ink-800">{t("or_url")}
              <input name="url" type="url" placeholder="https://" className={input} />
            </label>
            <div className="flex items-center gap-3 sm:col-span-2">
              <Button type="submit" disabled={busy}>{busy ? t("indexing") : t("upload")}</Button>
              <p className="text-xs text-ink-500">{t("upload_hint")}</p>
            </div>
          </form>
          {msg && <p role="status" className={`mt-3 text-sm ${msg.tone === "good" ? "text-brand-700" : "text-alert-600"}`}>{msg.text}</p>}
        </Card>
      )}
      <Card title={t("documents")}>
        {docs.error && <LoadError error={docs.error} onRetry={docs.reload} />}
        {docs.loading ? <Loading /> : (
          <DataTable
            caption={t("documents")}
            rows={docs.data?.data ?? []}
            rowKey={(r) => r.id}
            empty={<EmptyState title={t("empty")} body={factory.isAdmin ? t("empty_admin") : t("empty_viewer")} />}
            columns={[
              { key: "title", header: t("doc_title"), render: (r) => r.source_url
                ? <a href={r.source_url} target="_blank" rel="noopener noreferrer" className="text-brand-800 underline">{r.title}</a> : r.title },
              { key: "type", header: t("doc_type"), render: (r) => t(`types.${r.doc_type}`) },
              { key: "topics", header: t("topics"), render: (r) => (r.topics ?? []).map((k) => t(`topic_names.${k}`)).join(", ")
                + (r.year ? ` · ${r.year}` : "") + (r.version ? ` · ${r.version}` : "") },
              { key: "scope", header: t("scope"), render: (r) => <Badge tone={r.shared ? "neutral" : "good"}>{r.shared ? t("shared") : t("factory_only")}</Badge> },
              { key: "status", header: t("status"), render: (r) => (
                <Badge tone={r.status === "ready" ? "good" : r.status === "failed" ? "alert" : "warn"}>{t(`statuses.${r.status}`)}</Badge>) },
              { key: "chunks", header: t("passages"), numeric: true, render: (r) => fmt.num(r.chunk_count) },
              { key: "date", header: t("added"), render: (r) => fmt.date(r.uploaded_at) },
              { key: "x", header: "", render: (r) => (factory.isAdmin && !r.shared
                ? <button type="button" onClick={() => remove(r)} className="text-sm text-alert-600 underline">{t("delete")}</button> : null) },
            ]}
          />
        )}
      </Card>
    </div>
  );
}
