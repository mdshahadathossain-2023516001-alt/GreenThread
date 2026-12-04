import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { checkPassport, getPublicPassport } from "@/lib/public-passport";

export const revalidate = 60;

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  return { title: `Carbon passport ${slug}`, robots: { index: false } };
}

type Payload = {
  order?: { po_number?: string; product?: string; pieces?: number };
  factory?: { name?: string; city?: string; country?: string; mib_id?: string };
  period?: { start?: string; end?: string };
  emissions?: { kg_co2e_total?: number; kg_co2e_per_piece?: number };
  energy_by_source?: { energy_source: string; unit: string; energy: number; kg_co2e: number }[];
  data_quality?: { score?: number; metered_share?: number; filled_share?: number; estimated_share?: number };
  emission_factors?: { energy_source: string; country: string; kg_co2e_per_unit: number; unit: string; source_name: string }[];
  method_version?: string;
};

const n = (v: number | undefined, d = 0) =>
  v == null ? "-" : v.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d });
const pct = (v: number | undefined) => (v == null ? "-" : `${(v * 100).toFixed(1)}%`);

// GET /p/{public_slug}: public passport page. Anyone can open it from the QR
// code; the hash and signature are checked on every render.
export default async function PassportPage({ params }: Props) {
  const { slug } = await params;
  const p = await getPublicPassport(slug);
  if (!p) notFound();
  const v = await checkPassport(p);
  const pl = p.payload as Payload;

  return (
    <main className="wrap">
      {p.status === "superseded" && (
        <div className="banner" role="status">
          This version was superseded on {p.superseded_at?.slice(0, 10)}
          {p.superseded_reason ? ` (${p.superseded_reason})` : ""}. It still verifies, but it is not current.{" "}
          {p.latest_slug ? <a href={`/p/${p.latest_slug}`}>See the latest version</a> : null}
        </div>
      )}

      <header className="head">
        <div>
          <p className="eyebrow">GreenThread carbon passport · version {p.version}</p>
          <h1>{pl.order?.product ?? "Order"}</h1>
          <p className="muted">
            {pl.order?.po_number} · {pl.factory?.name}, {pl.factory?.city} {pl.factory?.country}
            {pl.factory?.mib_id ? ` · MIB ${pl.factory.mib_id}` : ""}
          </p>
        </div>
        <div className={v.verified ? "badge ok" : "badge bad"} aria-live="polite">
          {v.verified ? "✓ Verified" : "✗ Not verified"}
        </div>
      </header>

      {!v.verified && <p className="bad-text">{v.reason}. Do not rely on these figures.</p>}

      <section className="stats">
        <div>
          <span className="big">{n(pl.emissions?.kg_co2e_per_piece, 3)}</span>
          <span className="muted">kg CO₂e per piece</span>
        </div>
        <div>
          <span className="big">{n(pl.emissions?.kg_co2e_total)}</span>
          <span className="muted">kg CO₂e for {n(pl.order?.pieces)} pieces</span>
        </div>
        <div>
          <span className="big">{n(pl.data_quality?.score)}/100</span>
          <span className="muted">data quality</span>
        </div>
      </section>

      <section>
        <h2>Energy by source</h2>
        <table>
          <thead>
            <tr><th>Source</th><th className="num">Energy</th><th className="num">kg CO₂e</th></tr>
          </thead>
          <tbody>
            {(pl.energy_by_source ?? []).map((s) => (
              <tr key={s.energy_source}>
                <td>{s.energy_source.replace(/_/g, " ")}</td>
                <td className="num">{n(s.energy)} {s.unit}</td>
                <td className="num">{n(s.kg_co2e)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">
          Production period {pl.period?.start?.slice(0, 10)} to {pl.period?.end?.slice(0, 10)}. Metered {pct(pl.data_quality?.metered_share)},
          gap-filled {pct(pl.data_quality?.filled_share)}, estimated from bills {pct(pl.data_quality?.estimated_share)}. Method {pl.method_version}.
        </p>
      </section>

      <section>
        <h2>Emission factors</h2>
        <ul className="small">
          {(pl.emission_factors ?? []).map((f) => (
            <li key={f.energy_source + f.country}>
              {f.energy_source.replace(/_/g, " ")} ({f.country}): {f.kg_co2e_per_unit} kg CO₂e/{f.unit}. {f.source_name}
            </li>
          ))}
        </ul>
      </section>

      <section className="verify">
        <h2>Check it yourself</h2>
        <dl className="small">
          <dt>SHA-256 (published)</dt><dd className="mono">{p.sha256}</dd>
          <dt>SHA-256 (recomputed now)</dt><dd className="mono">{v.computedSha256 || "-"}</dd>
          <dt>Signature (Ed25519, key {p.key_id})</dt><dd className="mono">{p.signature}</dd>
          <dt>Published</dt><dd>{p.published_at}</dd>
        </dl>
        <p className="small">
          Download the <a href={`/p/${p.public_slug}/payload.json`}>signed payload</a> and the{" "}
          <a href="/.well-known/greenthread-key">public key</a>. The hash is SHA-256 of the payload in RFC 8785 canonical JSON;
          the signature is Ed25519 over that hash. <code>scripts/verify_passport.py</code> checks it without trusting this site.
        </p>
      </section>
    </main>
  );
}
