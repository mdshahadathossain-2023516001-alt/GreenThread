// Every translation key the screens use exists in every locale, and the locales
// have the same keys. Keys are read from the source: t("key"), t("ns:key"),
// and template keys t(`ns:prefix.${x}`) (the prefix must be an object).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const ROOT = new URL("..", import.meta.url).pathname;
const LOCALES = readdirSync(join(ROOT, "locales")).filter((d) => statSync(join(ROOT, "locales", d)).isDirectory());

type Dict = { [k: string]: string | Dict };
const load = (loc: string, ns: string): Dict => JSON.parse(readFileSync(join(ROOT, "locales", loc, `${ns}.json`), "utf8"));
const namespaces = readdirSync(join(ROOT, "locales/en")).map((f) => f.replace(/\.json$/, ""));

function lookup(d: Dict, path: string): string | Dict | undefined {
  return path.split(".").reduce<string | Dict | undefined>((o, k) => (o && typeof o === "object" ? o[k] : undefined), d);
}

function flatten(d: Dict, prefix = ""): Record<string, string> {
  return Object.fromEntries(Object.entries(d).flatMap(([k, v]) =>
    typeof v === "string" ? [[prefix + k, v]] : Object.entries(flatten(v, `${prefix}${k}.`))));
}

export function sourceFiles(dir = ROOT): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (["node_modules", ".next", "test", "preview-ui", "api"].includes(name)) return [];
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(name) ? [p] : [];
  });
}

type Use = { file: string; ns: string; key: string; template: boolean; plural: boolean };

function uses(): Use[] {
  const out: Use[] = [];
  for (const file of sourceFiles()) {
    const src = readFileSync(file, "utf8");
    const def = /(?:useTranslation|getT)\(\s*"([a-z]+)"/.exec(src)?.[1];
    for (const m of src.matchAll(/\bt\(\s*(["`])([^"`]+)\1([^)]*)/g)) {
      const raw = m[2];
      const template = m[1] === "`" && raw.includes("${");
      const [ns, key] = raw.includes(":") ? raw.split(":", 2) : [def ?? "common", raw];
      out.push({ file: relative(ROOT, file), ns, key: template ? key.slice(0, key.indexOf("${")).replace(/\.$/, "") : key,
                 template, plural: /\bcount\s*:/.test(m[3]) });
    }
  }
  return out;
}

for (const loc of LOCALES) {
  test(`every key used in the screens exists in "${loc}"`, () => {
    const missing: string[] = [];
    for (const u of uses()) {
      if (!namespaces.includes(u.ns)) {
        missing.push(`${u.file}: unknown namespace ${u.ns}`);
        continue;
      }
      const d = load(loc, u.ns);
      const v = lookup(d, u.key);
      const ok = u.template ? v !== undefined && typeof v === "object"
        : u.plural ? typeof lookup(d, `${u.key}_other`) === "string" && typeof lookup(d, `${u.key}_one`) === "string"
        : typeof v === "string";
      if (!ok) missing.push(`${u.file}: ${u.ns}:${u.key}`);
    }
    assert.deepEqual([...new Set(missing)], []);
  });
}

test("all locales have the same keys", () => {
  for (const ns of namespaces) {
    const en = Object.keys(flatten(load("en", ns))).sort();
    for (const loc of LOCALES.filter((l) => l !== "en")) {
      const other = Object.keys(flatten(load(loc, ns))).filter((k) => en.includes(k) || !/_(zero|two|few|many)$/.test(k)).sort();
      assert.deepEqual(other.filter((k) => !en.includes(k)), [], `${loc}/${ns}.json has keys English lacks`);
      assert.deepEqual(en.filter((k) => !other.includes(k)), [], `${loc}/${ns}.json is missing keys`);
    }
  }
});

// Values allowed to be identical or Latin-only in Bangla: language names are shown
// in their own script, and the Bangla passport page's toggle offers English.
const SAME_OK = new Set(["common:languages.en", "common:languages.bn", "common:units.null", "passport:language_toggle"]);

test("Bangla text is translated, not copied from English", () => {
  const bad: string[] = [];
  for (const ns of namespaces) {
    const en = flatten(load("en", ns));
    const bn = flatten(load("bn", ns));
    for (const [k, v] of Object.entries(bn)) {
      const id = `${ns}:${k}`;
      if (SAME_OK.has(id) || v === "") continue;
      if (v === en[k.replace(/_(zero|two|few|many)$/, "_other")]) bad.push(`${id} is identical to English`);
      else if (!/[ঀ-৿]/.test(v)) bad.push(`${id} has no Bangla text: ${v}`);
    }
  }
  assert.deepEqual(bad, []);
});

test("screens have no hard-coded English text", () => {
  const found: string[] = [];
  const dirs = ["app/app", "app/(auth)", "app/p", "components"].map((d) => join(ROOT, d));
  for (const file of sourceFiles().filter((f) => dirs.some((d) => f.startsWith(d)) && f.endsWith(".tsx"))) {
    readFileSync(file, "utf8").split("\n").forEach((line, i) => {
      // JSX text directly inside an element, e.g. <p>Sign in</p>
      for (const m of line.matchAll(/>\s*([A-Za-z][^<>{}=()]*[A-Za-z])\s*<\//g)) found.push(`${relative(ROOT, file)}:${i + 1} "${m[1]}"`);
      // user-visible attributes
      for (const m of line.matchAll(/\b(placeholder|aria-label|title|alt)="([^"]*[A-Za-z]{2,}[^"]*)"/g)) {
        if (!/^https?:\/\/$/.test(m[2])) found.push(`${relative(ROOT, file)}:${i + 1} ${m[1]}="${m[2]}"`);
      }
    });
  }
  assert.deepEqual(found, []);
});
