// The landing page's one drawing: a thread from a factory meter through three
// production lines into one order and its signed passport, with the evening peak
// band below. Static SVG; HeroScene and HowItWorks animate its parts by class name.
// Measured data, so the thread is solid (see lib/provenance.ts).

export type DiagramLabels = { meter: string; kwh: string; line_1: string; line_2: string; line_3: string; order: string; passport: string; peak: string; label: string };

const QR = "1110111001011011110101011101000111100101101101101111100110101111011101";
const BAND = { x: 150, w: 286 };
const hour = (h: number) => BAND.x + (BAND.w * h) / 24;

export function ThreadDiagram({ labels, tone = "ink", className = "" }: { labels: DiagramLabels; tone?: "ink" | "cotton"; className?: string }) {
  const c = tone === "ink"
    ? { thread: "#a9d8ba", node: "#0b3b23", nodeLine: "#a9d8ba", text: "#d5ecdd", faint: "rgb(255 255 255 / 0.18)", tag: "#fbf9f4", qr: "#072a19", band: "rgb(242 161 0 / 0.16)", job: "#a9d8ba" }
    : { thread: "#1f7a4a", node: "#ffffff", nodeLine: "#9aa39d", text: "#4d5651", faint: "#dde1de", tag: "#ffffff", qr: "#072a19", band: "rgb(242 161 0 / 0.18)", job: "#1f7a4a" };
  const lines = [{ y: 112, label: labels.line_1 }, { y: 200, label: labels.line_2 }, { y: 288, label: labels.line_3 }];
  const text = { fill: c.text, fontFamily: "var(--font-ledger)", fontSize: 12 } as const;
  // letter spacing would break Bangla conjuncts: Latin labels only
  const bangla = (s: string) => /[\u0980-\u09FF]/.test(s);
  const label = (s: string, upper = true) => ({ ...text, letterSpacing: bangla(s) ? 0 : "0.06em", children: bangla(s) || !upper ? s : s.toUpperCase() });
  return (
    <svg viewBox="0 0 640 400" role="img" aria-label={labels.label} className={className}>
      {/* meter */}
      <g className="gt-meter">
        <circle cx="64" cy="200" r="26" fill={c.node} stroke={c.nodeLine} strokeWidth="1.5" />
        <path d="M48 208 A17 17 0 0 1 80 208" fill="none" stroke={c.nodeLine} strokeWidth="1.5" strokeLinecap="round" />
        <path d="M64 208 L74 194" stroke={c.thread} strokeWidth="2" strokeLinecap="round" />
        <text x="64" y="158" textAnchor="middle" className="gt-label" {...label(labels.meter)} />
        <text x="64" y="250" textAnchor="middle" className="gt-label" {...label(labels.kwh, false)} />
      </g>
      {/* thread: meter → lines → order → passport */}
      <g fill="none" stroke={c.thread} strokeWidth="2" strokeLinecap="round">
        <path className="gt-in" d="M90 200 H150" />
        <path className="gt-branch" d="M150 200 C185 200 195 112 232 112" />
        <path className="gt-branch" d="M150 200 H232" />
        <path className="gt-branch" d="M150 200 C185 200 195 288 232 288" />
        <path className="gt-merge" d="M352 112 C392 112 400 200 436 200" />
        <path className="gt-merge" d="M352 200 H436" />
        <path className="gt-merge" d="M352 288 C392 288 400 200 436 200" />
        <path className="gt-out" d="M468 200 H528" />
      </g>
      {lines.map((l) => (
        <g key={l.y} className="gt-node">
          <rect x="232" y={l.y - 14} width="120" height="28" rx="6" fill={c.node} stroke={c.nodeLine} strokeWidth="1.5" />
          <path d={`M244 ${l.y} H340`} stroke={c.faint} strokeWidth="6" strokeLinecap="round" />
          <text x="232" y={l.y - 21} className="gt-label" {...label(l.label)} />
        </g>
      ))}
      {/* order: where the lines' shares meet */}
      <g className="gt-order">
        <circle cx="452" cy="200" r="16" fill={c.node} stroke={c.thread} strokeWidth="2" />
        <circle cx="452" cy="200" r="5" fill={c.thread} />
        <text x="452" y="170" textAnchor="middle" className="gt-label" {...label(labels.order)} />
      </g>
      {/* passport tag with its QR code and the verified seal */}
      <g className="gt-tag">
        <rect x="528" y="132" width="84" height="136" rx="10" fill={c.tag} />
        <circle cx="570" cy="148" r="4.5" fill={tone === "ink" ? "#072a19" : "#dde1de"} />
        <g className="gt-qr">
          {[...QR].map((on, i) => on === "1" && (
            <rect key={i} x={541 + (i % 7) * 8.5} y={166 + Math.floor(i / 7) * 8.5} width="7.5" height="7.5" rx="1" fill={c.qr} />
          ))}
        </g>
        <text x="570" y="294" textAnchor="middle" className="gt-label" {...label(labels.passport)} />
      </g>
      <g className="gt-seal">
        <circle cx="606" cy="258" r="17" fill="#f2a100" />
        <path className="gt-seal-check" d="M598 258 l5 5 l10 -11" fill="none" stroke="#072a19" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      {/* the day, with the 17:00-23:00 peak band; flexible jobs sit outside it */}
      <g className="gt-band-group">
        <line x1={BAND.x} y1="352" x2={BAND.x + BAND.w} y2="352" stroke={c.faint} strokeWidth="2" strokeLinecap="round" />
        <rect className="gt-band" x={hour(17)} y="338" width={hour(23) - hour(17)} height="28" rx="4" fill={c.band} />
        <text x={hour(17)} y="330" className="gt-label" {...label(labels.peak)} />
        <rect className="gt-job" data-from={hour(18)} x={hour(10)} y="346" width="20" height="12" rx="3" fill={c.job} />
        <rect className="gt-job" data-from={hour(20.5)} x={hour(13)} y="346" width="20" height="12" rx="3" fill={c.job} />
      </g>
    </svg>
  );
}
