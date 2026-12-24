// Motion and provenance foundations (docs/greenthread-frontend-plan.md):
// durations follow the plan's rules, every source type has its own line style,
// and GSAP only ever runs in client components.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { DURATION, EASE, STAGGER, staggerFor } from "../lib/motion/tokens.ts";
import { PROVENANCE } from "../lib/provenance.ts";

const ROOT = new URL("..", import.meta.url).pathname;

function sourceFiles(dir = ROOT): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (["node_modules", ".next", "test"].includes(name)) return [];
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });
}

test("durations: hover and press 0.15-0.3 s, entrances 0.5-0.8 s, a hero sequence at most 1.4 s", () => {
  for (const k of ["press", "hover"] as const) assert.ok(DURATION[k] >= 0.15 && DURATION[k] <= 0.3, k);
  for (const k of ["enter", "draw", "section"] as const) assert.ok(DURATION[k] >= 0.5 && DURATION[k] <= 0.8, k);
  assert.ok(DURATION.hero <= 1.4);
  assert.ok(DURATION.reduced <= 0.3, "the reduced-motion fade is short");
});

test("easing: weighted, never linear; back.out only for the seal", () => {
  assert.equal(EASE.enter, "power3.out");
  assert.equal(EASE.section, "expo.inOut");
  assert.equal(EASE.seal, "back.out(1.4)");
  assert.ok(!Object.values(EASE).some((e) => /linear|none|elastic|bounce/.test(e)));
});

test("a stagger never takes longer than its cap, however long the list", () => {
  assert.equal(staggerFor(1), 0);
  assert.equal(staggerFor(5), STAGGER.list);
  for (const n of [11, 50, 500]) assert.ok(staggerFor(n) * (n - 1) <= STAGGER.maxTotal + 1e-9, String(n));
});

test("provenance: every source type has a style, and no two look the same", () => {
  assert.deepEqual(Object.keys(PROVENANCE).sort(), ["bill", "estimated", "measured", "simulated"]);
  const looks = Object.values(PROVENANCE).map((s) => `${s.stroke}|${s.dash}`);
  assert.equal(new Set(looks).size, looks.length);
  assert.equal(PROVENANCE.measured.pattern, "solid");
  assert.equal(PROVENANCE.estimated.pattern, "dashed", "estimated is the running stitch");
  assert.equal(PROVENANCE.simulated.pattern, "dotted");
  for (const s of Object.values(PROVENANCE)) assert.equal(s.dash === null, s.pattern === "solid");
});

test("GSAP and the motion hooks are only imported by client components", () => {
  const gsapSpecifier = /^(gsap|gsap\/.+|@gsap\/.+)$|(^|\/)motion\/(gsap|gsap-lite|hooks)$/;
  const offenders: string[] = [];
  for (const file of sourceFiles()) {
    const src = readFileSync(file, "utf8");
    const specifiers = [...src.matchAll(/\bfrom\s+["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1] ?? m[2]);
    const inMotion = relative(ROOT, file).startsWith("lib/motion/");
    const usesGsap = specifiers.some((s) => gsapSpecifier.test(s) || (inMotion && /^\.\/(gsap|gsap-lite|hooks)$/.test(s)));
    if (usesGsap && !/^\s*["']use client["'];/.test(src)) offenders.push(relative(ROOT, file));
  }
  assert.deepEqual(offenders, [], `GSAP imported outside a "use client" file: ${offenders.join(", ")}`);
});

test("reduced motion switches CSS transitions off completely", () => {
  // even 0.01ms makes GSAP's fades end invisible (dialogs were unusable)
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
  assert.match(block, /transition-duration: 0s !important/);
});
