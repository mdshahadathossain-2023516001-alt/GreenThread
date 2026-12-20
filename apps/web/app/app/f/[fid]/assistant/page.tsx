"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFactory } from "@/components/app/FactoryContext";
import { Badge, Button, Card } from "@/components/ui";
import { api, ClientApiError, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Citation = {
  label: string; type: "document" | "tool"; title?: string; source_url?: string | null; page?: number | null;
  excerpt?: string; tool?: string; args?: Record<string, unknown>; source?: string | null;
  // document passages (plan 3): where in the document, and its publisher and year
  section_path?: string | null; year?: number | null; doc_type?: string;
};
type Message = { id: string; role: "user" | "assistant"; content: string; citations: Citation[]; not_found?: boolean; pending?: boolean };
type Thread = { id: string; title: string; updated_at: string };

/** Read a server-sent-events stream from a fetch response. */
async function* events(res: Response): AsyncGenerator<{ event: string; data: Record<string, unknown> }> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (ev && data) yield { event: ev, data: JSON.parse(data) };
    }
  }
}

/** Answer text with [D1]/[T2] labels turned into buttons that open the source. */
function AnswerText({ text, citations, onOpen }: { text: string; citations: Citation[]; onOpen: (c: Citation) => void }) {
  const parts = text.split(/(\[[DT]\d+\])/g);
  return (
    <p className="whitespace-pre-wrap leading-relaxed">
      {parts.map((p, i) => {
        const m = /^\[([DT]\d+)\]$/.exec(p);
        const c = m && citations.find((x) => x.label === m[1]);
        return c ? (
          <button key={i} type="button" onClick={() => onOpen(c)}
            className="mx-0.5 rounded bg-brand-50 px-1 text-xs font-semibold text-brand-800 ring-1 ring-brand-200 hover:bg-brand-100">
            {m![1]}
          </button>
        ) : <span key={i}>{p}</span>;
      })}
    </p>
  );
}

export default function Assistant() {
  const { t } = useTranslation("assistant");
  const f = useFormat();
  const factory = useFactory();
  const threads = useApi<{ data: Thread[] }>(`/api/v1/factories/${factory.id}/assistant/threads?limit=30`);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Citation | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const errorText = useErrorText();

  // braces: scrollIntoView can return a Promise in current browsers, and an effect may only return a cleanup function
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, status]);

  async function loadThread(id: string) {
    setThreadId(id);
    setError(null);
    const r = await api<{ data: { messages: Message[] } }>(`/api/v1/assistant/threads/${id}`);
    setMessages(r.data.messages);
  }

  function newThread() {
    setThreadId(null);
    setMessages([]);
    setError(null);
  }

  async function ask(e: React.FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (q.length < 2 || busy) return;
    setBusy(true);
    setError(null);
    setQuestion("");
    const pendingId = `pending-${Date.now()}`;
    setMessages((m) => [...m, { id: `q-${Date.now()}`, role: "user", content: q, citations: [] },
      { id: pendingId, role: "assistant", content: "", citations: [], pending: true }]);
    try {
      const res = await fetch(`/api/v1/factories/${factory.id}/assistant/ask`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ question: q, thread_id: threadId ?? undefined }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new ClientApiError(res.status, body?.error?.code ?? "generic", body?.error?.message ?? res.statusText);
      }
      for await (const { event, data } of events(res)) {
        if (event === "thread") setThreadId(String(data.thread_id));
        else if (event === "status") setStatus(t("searching"));
        else if (event === "tool") setStatus(t("checking", { tool: t(`tools.${data.name}`, { defaultValue: String(data.name) }) }));
        else if (event === "token") {
          setStatus(null);
          setMessages((m) => m.map((x) => (x.id === pendingId ? { ...x, content: x.content + String(data.text) } : x)));
        } else if (event === "done") {
          setMessages((m) => m.map((x) => (x.id === pendingId ? {
            id: String(data.message_id), role: "assistant", content: String(data.text),
            citations: data.citations as Citation[], not_found: Boolean(data.not_found),
          } : x)));
          threads.reload();
        } else if (event === "error") throw new ClientApiError(500, String(data.code ?? "assistant_failed"), String(data.message));
      }
    } catch (err) {
      setError(errorText(err));
      setMessages((m) => m.filter((x) => x.id !== pendingId));
    } finally {
      setBusy(false);
      setStatus(null);
    }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[16rem_1fr]">
      <aside className="order-2 lg:order-1">
        <Card title={t("conversations")} actions={<Button variant="ghost" onClick={newThread}>{t("new")}</Button>}>
          {!threads.data?.data.length ? <p className="text-sm text-ink-500">{t("no_threads")}</p> : (
            <ul className="max-h-80 space-y-1 overflow-y-auto lg:max-h-[60vh]">
              {threads.data.data.map((th) => (
                <li key={th.id}>
                  <button type="button" onClick={() => loadThread(th.id)} aria-current={th.id === threadId}
                    className={`w-full rounded-md px-2 py-1.5 text-left text-sm ${th.id === threadId ? "bg-brand-50 text-brand-800" : "hover:bg-ink-100"}`}>
                    <span className="line-clamp-2">{th.title}</span>
                    <span className="block text-xs text-ink-500">{f.date(th.updated_at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </aside>

      <section className="order-1 flex min-h-[60vh] flex-col rounded-xl border border-ink-200 bg-white shadow-sm lg:order-2">
        <div className="flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
          {messages.length === 0 && (
            <div className="space-y-2 text-sm text-ink-600">
              <p className="font-medium text-ink-800">{t("intro")}</p>
              <ul className="list-disc space-y-1 pl-5">
                {[t("example_1"), t("example_2"), t("example_3")].map((ex) => (
                  <li key={ex}><button type="button" className="text-left text-brand-800 underline" onClick={() => setQuestion(ex)}>{ex}</button></li>
                ))}
              </ul>
              <p className="text-xs text-ink-500">{t("grounding_note")}</p>
            </div>
          )}
          {messages.map((m) => (
            <div key={m.id} className={m.role === "user" ? "ml-auto max-w-[85%] rounded-xl bg-brand-700 px-3 py-2 text-white" : "max-w-[95%] text-ink-900"}>
              {m.role === "user" ? <p className="whitespace-pre-wrap">{m.content}</p> : m.pending && !m.content ? (
                <p className="text-sm text-ink-500" role="status">{status ?? t("thinking")}</p>
              ) : (
                <>
                  {m.not_found && <Badge tone="warn">{t("not_found_badge")}</Badge>}
                  <AnswerText text={m.content} citations={m.citations} onOpen={setOpen} />
                  {m.citations.length > 0 && (
                    <ul className="mt-2 flex flex-wrap gap-1 text-xs">
                      {m.citations.map((c) => (
                        <li key={c.label}>
                          <button type="button" onClick={() => setOpen(c)} className="rounded-full px-2 py-0.5 text-ink-700 ring-1 ring-ink-200 hover:bg-ink-100">
                            [{c.label}] {c.type === "document" ? c.title : t(`tools.${c.tool}`, { defaultValue: c.tool ?? "" })}
                            {c.type === "document" && (c.source || c.year) && (
                              <span className="text-ink-500"> · {[c.source, c.year].filter(Boolean).join(", ")}</span>
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </div>
          ))}
          <div ref={endRef} />
        </div>
        {error && <p role="alert" className="mx-4 mb-2 rounded-lg bg-alert-50 p-2 text-sm text-alert-700">{error}</p>}
        <form onSubmit={ask} className="flex gap-2 border-t border-ink-200 p-3">
          <label htmlFor="q" className="sr-only">{t("question")}</label>
          <textarea id="q" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={t("placeholder")}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(e); } }}
            className="min-h-12 flex-1 resize-none rounded-lg border border-ink-300 px-3 py-2 text-base focus:border-brand-500 focus:outline-none" />
          <Button type="submit" disabled={busy || question.trim().length < 2}>{t("send")}</Button>
        </form>
      </section>

      {open && (
        <div role="dialog" aria-modal="true" aria-label={t("source")} className="fixed inset-0 z-20 flex items-end justify-center bg-ink-900/40 p-4 sm:items-center"
          onClick={() => setOpen(null)}>
          <div className="max-h-[80vh] w-full max-w-lg overflow-y-auto rounded-xl bg-white p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-start justify-between gap-2">
              <h3 className="font-semibold text-ink-900">
                [{open.label}] {open.type === "document" ? open.title : t(`tools.${open.tool}`, { defaultValue: open.tool ?? "" })}
              </h3>
              <button type="button" onClick={() => setOpen(null)} className="rounded px-2 text-ink-500 hover:bg-ink-100" aria-label={t("common:close")}>✕</button>
            </div>
            {open.type === "document" ? (
              <>
                {open.section_path && <p className="text-sm text-ink-700">{t("section", { path: open.section_path })}</p>}
                {(open.source || open.year) && (
                  <p className="text-xs text-ink-500">{t("published", { source: open.source ?? "", year: open.year ?? "" })}</p>
                )}
                {open.doc_type === "reference" && <p className="text-xs text-ink-500">{t("reference_note")}</p>}
                {open.page && <p className="text-xs text-ink-500">{t("page", { page: f.num(open.page) })}</p>}
                <blockquote className="mt-2 whitespace-pre-wrap border-l-4 border-accent-500 pl-3 text-sm text-ink-800">{open.excerpt}</blockquote>
                {open.source_url && (
                  <a href={open.source_url} target="_blank" rel="noopener noreferrer" className="mt-3 inline-block text-sm text-brand-800 underline">{t("open_document")}</a>
                )}
              </>
            ) : (
              <div className="space-y-1 text-sm text-ink-700">
                <p>{t("tool_source", { source: open.source ?? "" })}</p>
                <pre className="overflow-x-auto rounded bg-ink-50 p-2 font-mono text-xs">{JSON.stringify(open.args, null, 2)}</pre>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
