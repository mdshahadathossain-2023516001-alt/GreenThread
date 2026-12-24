"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useFactory } from "@/components/app/FactoryContext";
import { Button, Dialog, Spinner } from "@/components/ui";
import { FIELD, FIELD_BORDER, FOCUS } from "@/components/ui/styles";
import { useMediaQuery } from "@/lib/motion/chart";
import { api, ClientApiError, useApi, useErrorText } from "@/lib/api-client";
import { answerParts } from "@/lib/citations";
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
  const byLabel = new Map(citations.map((c) => [c.label, c]));
  return (
    <p className="whitespace-pre-wrap leading-relaxed">
      {answerParts(text, new Set(byLabel.keys())).map((p, i) => p.kind === "text" ? <span key={i}>{p.text}</span> : (
        <span key={i} className="whitespace-nowrap">
          {p.labels.map((label) => {
            const c = byLabel.get(label);
            return c ? (
              <button key={label} type="button" onClick={() => onOpen(c)}
                className="mx-0.5 rounded-[4px] bg-tint-brand px-1 font-ledger text-xs font-semibold text-heading-2 ring-1 ring-edge-brand hover:bg-tint-brand-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus">
                {label}
              </button>
            ) : <span key={label} className="mx-0.5 font-ledger text-xs">{label}</span>;
          })}
        </span>
      ))}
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
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [threadsOpen, setThreadsOpen] = useState(false);
  const wide = useMediaQuery("(min-width: 1024px)");
  const endRef = useRef<HTMLDivElement>(null);
  const errorText = useErrorText();

  // a block body: current browsers return a Promise from scrollIntoView, and an effect
  // that returns anything but a cleanup function crashes React when it re-runs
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

  // which answer's sources the panel shows: the one picked, else the latest with sources
  const withSources = messages.filter((m) => m.role === "assistant" && m.citations.length > 0);
  const selected = messages.find((m) => m.id === selectedId) ?? withSources[withSources.length - 1] ?? null;
  const openCitation = (m: Message, c: Citation) => {
    setSelectedId(m.id);
    setOpen(c);
    if (!wide) setDialogOpen(true);
  };
  const currentTitle = threads.data?.data.find((th) => th.id === threadId)?.title;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-h2 font-medium text-heading">{t("title")}</h2>
          {currentTitle && <p className="truncate text-sm text-muted">{currentTitle}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setThreadsOpen(true)}>
            {t("conversations")}{threads.data ? ` · ${f.num(threads.data.data.length)}` : ""}
          </Button>
          <Button variant="ghost" onClick={() => { newThread(); setSelectedId(null); setOpen(null); }}>{t("new_conversation")}</Button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
        {/* the conversation */}
        <section aria-label={t("conversations")} className="flex min-h-[28rem] flex-col rounded-card border border-line bg-surface lg:min-h-[60vh]">
          <div className="flex-1 space-y-5 overflow-y-auto p-4 sm:p-5" aria-live="polite">
            {messages.length === 0 && (
              <div className="space-y-3 text-sm text-fg-3">
                <p className="font-medium text-fg">{t("intro")}</p>
                <ul className="flex flex-col gap-2">
                  {[t("example_1"), t("example_2"), t("example_3")].map((ex) => (
                    <li key={ex}>
                      <button type="button" onClick={() => setQuestion(ex)}
                        className={`rounded-card border border-line px-3 py-2 text-left text-heading-2 hover:border-brand-500 hover:bg-tint-brand ${FOCUS}`}>{ex}</button>
                    </li>
                  ))}
                </ul>
                <p className="text-xs text-muted">{t("grounding_note")}</p>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={m.role === "user" ? "ml-auto max-w-[85%] rounded-card bg-brand-700 px-3 py-2 text-white" : "max-w-full text-fg"}>
                {m.role === "user" ? <p className="whitespace-pre-wrap">{m.content}</p> : m.pending && !m.content ? (
                  <p className="flex items-center gap-2 text-sm text-muted" role="status"><Spinner />{status ?? t("thinking")}</p>
                ) : m.not_found ? (
                  // nothing supports an answer: say so plainly, not as an error
                  <div className="rounded-card border border-dashed border-line-strong bg-canvas p-4">
                    <p className="font-medium text-fg">{t("not_found_badge")}</p>
                    <p className="mt-1 text-sm text-fg-3">{t("not_found_body")}</p>
                    {m.content && <div className="mt-3 text-sm text-fg-2"><AnswerText text={m.content} citations={m.citations} onOpen={(c) => openCitation(m, c)} /></div>}
                  </div>
                ) : (
                  <div className={`rounded-card ${selected?.id === m.id && wide ? "lg:-mx-2 lg:bg-canvas lg:px-2 lg:py-1" : ""}`}>
                    <AnswerText text={m.content} citations={m.citations} onOpen={(c) => openCitation(m, c)} />
                    {m.citations.length > 0 && (
                      <button type="button" onClick={() => { setSelectedId(m.id); setOpen(null); if (!wide) setDialogOpen(true); }}
                        className={`mt-2 rounded-card text-xs font-medium text-link underline underline-offset-4 ${FOCUS}`}>
                        {t("show_sources")} · {f.num(m.citations.length)}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
            <div ref={endRef} />
          </div>
          {error && <p role="alert" className="mx-4 mb-2 rounded-card border border-edge-alert bg-tint-alert p-2 text-sm text-on-alert">{error}</p>}
          <form onSubmit={ask} className="flex items-end gap-2 border-t border-line p-3">
            <label htmlFor="q" className="sr-only">{t("question")}</label>
            <textarea id="q" rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={t("placeholder")}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(e); } }}
              className={`${FIELD} ${FIELD_BORDER.normal} min-h-12 flex-1 resize-none`} />
            <Button type="submit" loading={busy} disabled={busy || question.trim().length < 2}>{t("send")}</Button>
          </form>
        </section>

        {/* the sources of the selected answer (desktop); phones open them in a dialog */}
        <aside aria-label={t("sources_title")} className="hidden rounded-card border border-line bg-surface p-4 lg:sticky lg:top-20 lg:block">
          <SourcesPanel message={selected} open={open} onOpen={(c) => setOpen(c)} onBack={() => setOpen(null)} />
        </aside>
      </div>

      <Dialog open={dialogOpen} onClose={() => setDialogOpen(false)} title={open ? `[${open.label}]` : t("sources_title")}>
        <SourcesPanel message={selected} open={open} onOpen={(c) => setOpen(c)} onBack={() => setOpen(null)} bare />
      </Dialog>

      <Dialog open={threadsOpen} onClose={() => setThreadsOpen(false)} title={t("conversations")}>
        {!threads.data?.data.length ? <p className="text-sm text-muted">{t("no_threads")}</p> : (
          <ul className="-mx-2 max-h-[60vh] space-y-0.5 overflow-y-auto">
            {threads.data.data.map((th) => (
              <li key={th.id}>
                <button type="button" aria-current={th.id === threadId}
                  onClick={() => { loadThread(th.id); setSelectedId(null); setOpen(null); setThreadsOpen(false); }}
                  className={`w-full rounded-card border-l-2 px-3 py-2 text-left text-sm ${FOCUS} ${th.id === threadId ? "border-accent-500 bg-canvas text-heading" : "border-transparent hover:bg-canvas"}`}>
                  <span className="line-clamp-2">{th.title}</span>
                  <span className="block text-xs text-subtle">{f.date(th.updated_at)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Dialog>
    </div>
  );
}

/** The citations of one answer, and one passage when picked. */
function SourcesPanel({ message, open, onOpen, onBack, bare = false }: {
  message: Message | null; open: Citation | null; onOpen: (c: Citation) => void; onBack: () => void; bare?: boolean;
}) {
  const { t } = useTranslation("assistant");
  const f = useFormat();
  if (open) {
    return (
      <div className="space-y-2">
        <button type="button" onClick={onBack} className={`rounded-card text-xs font-medium text-link underline underline-offset-4 ${FOCUS}`}>← {t("back_to_sources")}</button>
        <h3 className="font-semibold text-fg">
          {!bare && <span className="mr-1 font-ledger text-xs text-subtle">[{open.label}]</span>}
          {open.type === "document" ? open.title : t(`tools.${open.tool}`, { defaultValue: open.tool ?? "" })}
        </h3>
        {open.type === "document" ? (
          <>
            {open.section_path && <p className="text-sm text-fg-3">{t("section", { path: open.section_path })}</p>}
            {(open.source || open.year) && <p className="text-xs text-muted">{t("published", { source: open.source ?? "", year: open.year ?? "" })}</p>}
            {open.doc_type === "reference" && <p className="text-xs text-muted">{t("reference_note")}</p>}
            {open.page && <p className="text-xs text-muted">{t("page", { page: f.num(open.page) })}</p>}
            <blockquote className="mt-2 whitespace-pre-wrap border-l-2 border-brand-500 pl-3 text-sm text-fg-2">{open.excerpt}</blockquote>
            {open.source_url && (
              <a href={open.source_url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-sm text-heading-2 underline underline-offset-4">{t("open_document")}</a>
            )}
          </>
        ) : (
          <div className="space-y-1 text-sm text-fg-3">
            <p>{t("tool_source", { source: open.source ?? "" })}</p>
            <pre className="overflow-x-auto rounded-card bg-canvas p-2 font-ledger text-xs">{JSON.stringify(open.args, null, 2)}</pre>
          </div>
        )}
      </div>
    );
  }
  return (
    <div>
      {!bare && <h3 className="mb-2 text-sm font-semibold text-fg">{t("sources_title")}</h3>}
      {!message ? <p className="text-sm text-muted">{t("sources_empty")}</p> : (
        <>
          <p className="mb-2 text-xs text-muted">{t("sources_of")}</p>
          <ul className="space-y-1.5">
            {message.citations.map((c) => (
              <li key={c.label}>
                <button type="button" onClick={() => onOpen(c)}
                  className={`w-full rounded-card border border-line px-3 py-2 text-left text-sm hover:border-brand-500 hover:bg-tint-brand ${FOCUS}`}>
                  <span className="mr-1 font-ledger text-xs text-link">[{c.label}]</span>
                  {c.type === "document" ? c.title : t(`tools.${c.tool}`, { defaultValue: c.tool ?? "" })}
                  {c.type === "document" && (c.source || c.year) && (
                    <span className="block text-xs text-subtle">{[c.source, c.year].filter(Boolean).join(", ")}</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
