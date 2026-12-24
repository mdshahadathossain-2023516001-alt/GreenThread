import { KbDocumentInput } from "@greenthread/schema";
import { coreError, coreFetch } from "@/lib/core";
import { fileKind } from "@/lib/file-type";
import { ApiError, fromPostgrest, fromZod, json } from "@/lib/http";
import { id, requireRole, route } from "@/lib/route";

const TEXT = new Set(["text/plain", "text/markdown", "text/html"]);

// GET /api/v1/factories/{id}/kb/documents: shared public documents and this factory's own.
export const GET = route<{ id: string }>({}, async ({ supabase, params }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, null);
  const { data, error } = await supabase
    .from("kb_documents")
    .select("id, factory_id, title, source_url, doc_type, language, status, chunk_count, error, uploaded_at, topics, year, version")
    .or(`factory_id.is.null,factory_id.eq.${fid}`)
    .order("uploaded_at", { ascending: false })
    .limit(200);
  if (error) throw fromPostgrest(error);
  return { data: data.map((d) => ({ ...d, shared: d.factory_id === null })) };
});

// POST /api/v1/factories/{id}/kb/documents (multipart: file or url, title, doc_type, language, topics, year)
// factory_admin uploads a buyer code or internal document; the core service indexes it.
export const POST = route<{ id: string }>({ write: true }, async ({ supabase, req, params, accessToken }) => {
  const fid = id(params.id, "factory");
  await requireRole(supabase, fid, ["factory_admin"]);
  const form = await req.formData().catch(() => {
    throw new ApiError(400, "invalid_form", "send multipart/form-data");
  });
  const fields = KbDocumentInput.safeParse({
    title: form.get("title") ?? undefined,
    doc_type: form.get("doc_type") ?? undefined,
    language: form.get("language") ?? undefined,
    source_url: form.get("source_url") || undefined,
    url: form.get("url") || undefined,
    topics: form.getAll("topics").length ? form.getAll("topics").map(String) : undefined,
    year: form.get("year") || undefined,
  });
  if (!fields.success) throw fromZod(fields.error);
  const file = form.get("file");
  const hasFile = file instanceof File && file.size > 0;
  if (hasFile === Boolean(fields.data.url)) throw new ApiError(422, "validation_failed", "send a file or a url");
  if (hasFile && (file.size > 20 * 1024 * 1024)) throw new ApiError(413, "too_large", "documents are limited to 20 MB");
  const kind = hasFile ? await fileKind(file) : null;
  if (hasFile && !(file.type === "application/pdf" ? kind === "pdf" : TEXT.has(file.type) && kind === "text")) throw new ApiError(415, "unsupported_type", "upload a PDF, text, Markdown or HTML file");

  const fwd = new FormData();
  fwd.set("factory_id", fid);
  for (const [k, v] of Object.entries(fields.data)) {
    if (k === "topics") { if (Array.isArray(v) && v.length) fwd.set("topics", v.join(",")); }
    else if (v) fwd.set(k, String(v));
  }
  if (hasFile) fwd.set("file", file, file.name);
  const res = await coreFetch("/assistant/documents", { body: fwd, userToken: accessToken, timeoutMs: 300_000 });
  if (!res.ok) throw await coreError(res);
  return json({ data: await res.json() }, { status: 201 });
});
