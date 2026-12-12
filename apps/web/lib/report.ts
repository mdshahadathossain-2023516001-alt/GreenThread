// Buyer report (PDF) and DPP-ready JSON export, built from a passport row.
// Pure functions of their inputs so tests can run them without a database.
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFPage } from "pdf-lib";
import QRCode from "qrcode";
import { sourceShares, val, type Figure } from "./figure.ts";

export type PassportRow = {
  id: string;
  order_id: string;
  factory_id: string;
  version: number;
  status: "draft" | "in_review" | "approved" | "rejected" | "published" | "superseded";
  payload: unknown;
  sha256: string | null;
  signature: string | null;
  key_id: string | null;
  public_slug: string | null;
  published_at: string | null;
  superseded_at?: string | null;
  superseded_reason?: string | null;
};

type Payload = {
  schema?: string;
  method_version?: string;
  order?: { id?: string; po_number?: string; product?: string; pieces?: number; start_date?: string; end_date?: string };
  factory?: { id?: string; name?: string; country?: string; city?: string | null; mib_id?: string | null };
  period?: { start?: string; end?: string };
  allocations?: { line_name?: string; line_type?: string; share?: number; machine_hours?: number }[];
  energy_by_source?: { energy_source: string; unit: string; energy: Figure; kg_co2e: Figure }[];
  emissions?: {
    kg_co2e_total?: Figure;
    kg_co2e_per_piece?: Figure;
    kg_co2e_lines?: Figure;
    kg_co2e_shared?: Figure;
    shared_output_share?: number;
  };
  data_quality?: { score?: number; shares?: Record<string, number>; metered_share?: number; filled_share?: number; estimated_share?: number };
  emission_factors?: { energy_source: string; country: string; kg_co2e_per_unit: number; unit: string; source_name: string; source_url?: string | null }[];
  warnings?: (string | { code: string; note?: string })[];
};

export function siteUrl(): string {
  return (process.env.PUBLIC_SITE_URL ?? process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
}

export function verifyUrl(p: PassportRow): string | null {
  return p.public_slug ? `${siteUrl()}/p/${p.public_slug}` : null;
}

/**
 * DPP-ready export: the signed passport exactly as published (so anyone can
 * re-verify it), plus a flat summary using Digital Product Passport style
 * field names for import into a buyer's PLM or DPP system.
 */
export function dppJson(p: PassportRow) {
  const pl = (p.payload ?? {}) as Payload;
  const e = pl.emissions ?? {};
  return {
    "@type": "GreenThreadCarbonPassport",
    format_version: "1.0",
    status: p.status,
    verification: {
      verified_by_signature: p.status === "published" || p.status === "superseded",
      algorithm: "Ed25519 over SHA-256 of RFC 8785 canonical JSON",
      sha256: p.sha256,
      signature: p.signature,
      key_id: p.key_id,
      public_key_url: `${siteUrl()}/.well-known/greenthread-key`,
      verify_url: verifyUrl(p),
    },
    product: {
      identifier: { scheme: "buyer_po", value: pl.order?.po_number ?? null },
      description: pl.order?.product ?? null,
      quantity: { value: pl.order?.pieces ?? null, unit: "piece" },
      production_period: { start: pl.period?.start ?? null, end: pl.period?.end ?? null },
    },
    manufacturer: {
      name: pl.factory?.name ?? null,
      country: pl.factory?.country ?? null,
      city: pl.factory?.city ?? null,
      registration_id: pl.factory?.mib_id ? { scheme: "BGMEA_MIB", value: pl.factory.mib_id } : null,
    },
    carbon_footprint: {
      scope: "factory energy (scope 1 and 2) for the manufacturing stage",
      declared_unit: "1 piece",
      kg_co2e_per_unit: val(e.kg_co2e_per_piece),
      kg_co2e_total: val(e.kg_co2e_total),
      breakdown: { production_lines_kg: val(e.kg_co2e_lines), shared_loads_kg: val(e.kg_co2e_shared) },
      // provenance of each figure (payload v2): source type, confidence and source reference
      provenance: typeof e.kg_co2e_total === "object" ? { kg_co2e_total: e.kg_co2e_total, kg_co2e_per_unit: e.kg_co2e_per_piece } : null,
      source_type_shares: sourceShares(pl.data_quality),
      energy_by_source: pl.energy_by_source ?? [],
      method: pl.method_version ?? null,
      emission_factors: pl.emission_factors ?? [],
      data_quality: pl.data_quality ?? null,
      warnings: pl.warnings ?? [],
    },
    passport: {
      version: p.version,
      published_at: p.published_at,
      superseded_at: p.superseded_at ?? null,
      superseded_reason: p.superseded_reason ?? null,
      payload: p.payload,
    },
  };
}

// Standard PDF fonts only encode WinAnsi; replace what they cannot draw.
export function pdfSafe(s: unknown): string {
  return String(s ?? "")
    .replace(/[‐-―]/g, "-")
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/₂/g, "2")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "?");
}

const fmt = (n: number | undefined | null, digits = 1) =>
  n == null || !Number.isFinite(n) ? "-" : n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits });
const pct = (n: number | undefined | null) => (n == null ? "-" : `${(n * 100).toFixed(1)}%`);

export async function reportPdf(p: PassportRow): Promise<Uint8Array> {
  const pl = (p.payload ?? {}) as Payload;
  const doc = await PDFDocument.create();
  doc.setTitle(pdfSafe(`Carbon passport ${pl.order?.po_number ?? ""}`));
  doc.setProducer("GreenThread");
  doc.setCreationDate(p.published_at ? new Date(p.published_at) : new Date());
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const mono = await doc.embedFont(StandardFonts.Courier);
  const page = doc.addPage([595.28, 841.89]); // A4
  const green = rgb(0.06, 0.42, 0.25);
  const grey = rgb(0.35, 0.35, 0.35);
  let y = 800;

  const text = (s: unknown, x: number, size = 10, f: PDFFont = font, color = rgb(0, 0, 0)) =>
    page.drawText(pdfSafe(s), { x, y, size, font: f, color });
  const row = (cells: [unknown, number][], size = 9, f: PDFFont = font) => {
    for (const [s, x] of cells) text(s, x, size, f);
    y -= size + 5;
  };
  const heading = (s: string) => {
    y -= 8;
    text(s, 40, 12, bold, green);
    y -= 18;
  };

  text("GreenThread carbon passport", 40, 20, bold, green);
  y -= 22;
  if (p.status !== "published" && p.status !== "superseded") {
    text(`${p.status.replace("_", " ").toUpperCase()} - not signed, not for distribution`, 40, 11, bold, rgb(0.75, 0.1, 0.1));
    y -= 16;
  } else if (p.status === "superseded") {
    text(`SUPERSEDED${p.superseded_reason ? `: ${p.superseded_reason}` : ""} - see the latest version online`, 40, 10, bold, rgb(0.75, 0.4, 0));
    y -= 16;
  }
  text(`${pl.order?.po_number ?? ""}  |  ${pl.order?.product ?? ""}`, 40, 11, bold);
  y -= 16;
  text(`${pl.factory?.name ?? ""}, ${pl.factory?.city ?? ""} ${pl.factory?.country ?? ""}${pl.factory?.mib_id ? `  (MIB ${pl.factory.mib_id})` : ""}`, 40, 10);
  y -= 14;
  text(`Production period ${pl.period?.start?.slice(0, 10) ?? "?"} to ${pl.period?.end?.slice(0, 10) ?? "?"}   |   ${fmt(pl.order?.pieces, 0)} pieces   |   version ${p.version}`, 40, 9, font, grey);
  y -= 30;

  // headline numbers
  const e = pl.emissions ?? {};
  text(`${fmt(val(e.kg_co2e_per_piece), 3)} kg CO2e per piece`, 40, 22, bold);
  y -= 20;
  text(`${fmt(val(e.kg_co2e_total), 0)} kg CO2e for the order   |   data quality ${fmt(pl.data_quality?.score, 0)}/100`, 40, 10, font, grey);
  y -= 10;

  heading("Energy by source");
  row([["Source", 40], ["Energy", 220], ["kg CO2e", 340]], 9, bold);
  for (const s of pl.energy_by_source ?? []) {
    row([[s.energy_source.replace(/_/g, " "), 40], [`${fmt(val(s.energy), 0)} ${s.unit}`, 220], [fmt(val(s.kg_co2e), 0), 340]]);
  }

  heading("Where the emissions come from");
  row([["Line", 40], ["Type", 160], ["Order share of line", 260], ["Machine hours", 400]], 9, bold);
  const allocs = pl.allocations ?? [];
  for (const a of allocs.slice(0, 12)) {
    row([[a.line_name ?? "", 40], [a.line_type ?? "", 160], [pct(a.share), 260], [fmt(a.machine_hours, 1), 400]]);
  }
  if (allocs.length > 12) row([[`+ ${allocs.length - 12} more allocations (see report.json)`, 40]]);
  y -= 4;
  text(
    `Production lines ${fmt(val(e.kg_co2e_lines), 0)} kg; shared loads (utilities, lighting, generator) ${fmt(val(e.kg_co2e_shared), 0)} kg at ${pct(e.shared_output_share)} of factory output.`,
    40, 8.5, font, grey,
  );
  y -= 12;

  heading("Data quality");
  const sh = sourceShares(pl.data_quality);
  text(`Measured ${pct(sh.measured)}   |   from bills ${pct(sh.bill)}   |   AI-estimated ${pct(sh.estimated)}   |   simulated (demo) ${pct(sh.simulated)}`, 40, 9);
  y -= 14;

  heading("Emission factors");
  for (const f of (pl.emission_factors ?? []).slice(0, 6)) {
    text(`${f.energy_source.replace(/_/g, " ")} (${f.country}): ${f.kg_co2e_per_unit} kg CO2e/${f.unit} - ${f.source_name}`.slice(0, 120), 40, 8);
    y -= 12;
  }
  if (pl.warnings?.length) {
    heading("Warnings");
    for (const w of pl.warnings.slice(0, 4)) {
      text((typeof w === "string" ? w : w.note ?? w.code).slice(0, 120), 40, 8, font, rgb(0.75, 0.4, 0));
      y -= 12;
    }
  }

  // verification block with QR code
  const url = verifyUrl(p);
  const boxTop = 200;
  page.drawRectangle({ x: 30, y: 40, width: 535, height: boxTop - 30, borderColor: green, borderWidth: 1 });
  y = boxTop - 10;
  text("Verify this passport", 40, 12, bold, green);
  y -= 16;
  if (url) {
    const png = await QRCode.toBuffer(url, { margin: 1, width: 240, errorCorrectionLevel: "M" });
    const img = await doc.embedPng(png);
    page.drawImage(img, { x: 440, y: 55, width: 115, height: 115 });
    text("Scan the code or open:", 40, 9);
    y -= 12;
    text(url, 40, 9, bold);
    y -= 16;
  } else {
    text("Not published yet: there is no signature to verify.", 40, 9);
    y -= 16;
  }
  drawWrapped(page, `SHA-256: ${p.sha256 ?? "-"}`, 40, y, 7.5, mono, 380);
  y -= 22;
  drawWrapped(page, `Ed25519 signature (${p.key_id ?? "-"}): ${p.signature ?? "-"}`, 40, y, 7.5, mono, 380);
  y -= 34;
  text(`Method ${pl.method_version ?? "-"}. Public key: ${siteUrl()}/.well-known/greenthread-key`, 40, 7.5, font, grey);

  return doc.save();
}

function drawWrapped(page: PDFPage, s: string, x: number, y: number, size: number, f: PDFFont, width: number) {
  const perLine = Math.max(10, Math.floor(width / f.widthOfTextAtSize("M", size)));
  for (let i = 0, line = 0; i < s.length && line < 4; i += perLine, line++) {
    page.drawText(pdfSafe(s.slice(i, i + perLine)), { x, y: y - line * (size + 2), size, font: f });
  }
}
