// What a file really is, from its first bytes. The browser's file.type only repeats the
// file's name, and anyone can rename a file.
export type FileKind = "pdf" | "png" | "jpg" | "webp" | "zip" | "text" | "unknown";
export const MIME = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", webp: "image/webp" } as const;

export function kindOf(b: Uint8Array): FileKind {
  const at = (i: number, ...v: number[]) => v.every((x, k) => b[i + k] === x);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpg";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  if (at(0, 0x50, 0x4b, 0x03, 0x04)) return "zip";   // .xlsx is a zip
  // the PDF standard lets a few bytes come before the mark
  if (new TextDecoder("latin1").decode(b.subarray(0, 1024)).includes("%PDF-")) return "pdf";
  if (at(0, 0xff, 0xfe) || at(0, 0xfe, 0xff)) return "text";   // UTF-16 from Excel
  return b.length > 0 && !b.includes(0) && !at(0, 0x4d, 0x5a) ? "text" : "unknown";
}

export async function fileKind(file: Blob): Promise<FileKind> {
  return kindOf(new Uint8Array(await file.slice(0, 4096).arrayBuffer()));
}
