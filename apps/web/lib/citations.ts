// Splits an assistant answer into text and citation marks. A mark is one label in
// brackets ("[D4]") or several ("[D1, D2, D3, D4]", "[D2; T1]"); each label becomes
// its own chip on the assistant page. Labels without a matching source stay text.

export type AnswerPart = { kind: "text"; text: string } | { kind: "cite"; text: string; labels: string[] };

const MARK = /\[\s*[DT]\d+(?:\s*[,;]\s*[DT]\d+)*\s*\]/g;

export function answerParts(text: string, known: ReadonlySet<string>): AnswerPart[] {
  const parts: AnswerPart[] = [];
  let last = 0;
  for (const m of text.matchAll(MARK)) {
    const at = m.index ?? 0;
    const labels = m[0].match(/[DT]\d+/g) ?? [];
    if (!labels.some((l) => known.has(l))) continue; // nothing to open: keep it as text
    if (at > last) parts.push({ kind: "text", text: text.slice(last, at) });
    parts.push({ kind: "cite", text: m[0], labels });
    last = at + m[0].length;
  }
  if (last < text.length) parts.push({ kind: "text", text: text.slice(last) });
  return parts;
}
