import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { PDFDocument } from "pdf-lib";
import { importPrivateKey, signPassport, toBase64Url, verifyPassport } from "@greenthread/passport";
import { CreateOrder, DecideSchedule, EmissionsQuery, FlexibleLoadInput, InviteMember, RegisterMeter, SetAllocations, TariffInput, UpdateRecommendation } from "@greenthread/schema";
import { ApiError, afterCursorFilter, decodeCursor, encodeCursor, errorResponse, fromPostgrest, page, stopOnFault } from "../lib/http.ts";
import { clientError } from "../lib/api-client.ts";
import { dppJson, pdfSafe, reportPdf, type PassportRow } from "../lib/report.ts";

const payload = {
  schema: "greenthread.passport/1",
  method_version: "gt-alloc-1.0",
  order: { id: "00000000-0000-4000-8000-0000000000a1", po_number: "PO-2026-0001", product: "Crew-neck T-shirt", pieces: 40000 },
  factory: { id: "f0000000-0000-4000-8000-000000000001", name: "Demo Knit Composite Ltd", city: "Gazipur", country: "BD", mib_id: "BD-DEMO-0001" },
  period: { start: "2026-11-03T18:00:00+00:00", end: "2026-11-18T18:00:00+00:00" },
  allocations: [{ line_name: "Sewing 1", line_type: "sewing", share: 0.55, machine_hours: 2684.7 }],
  energy_by_source: [{ energy_source: "grid_electricity", unit: "kWh", energy: 12127.3488, kg_co2e: 7518.9563 }],
  emissions: { kg_co2e_total: 12588.6216, kg_co2e_per_piece: 0.314716, kg_co2e_lines: 5031.97, kg_co2e_shared: 7556.66, shared_output_share: 0.405 },
  data_quality: { score: 100, metered_share: 0.9992, filled_share: 0.0008, estimated_share: 0 },
  emission_factors: [{ energy_source: "grid_electricity", country: "BD", kg_co2e_per_unit: 0.62, unit: "kWh", source_name: "Bangladesh grid" }],
  warnings: [],
};

async function keypair() {
  const kp = (await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  const raw = new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey));
  return { privateKey: await importPrivateKey(toBase64Url(pkcs8)), publicKey: toBase64Url(raw) };
}

test("published passport verifies; one changed byte does not", async () => {
  const { privateKey, publicKey } = await keypair();
  const signed = await signPassport(payload, privateKey);
  const ok = await verifyPassport({ payload, sha256: signed.sha256, signature: signed.signature, publicKey });
  assert.equal(ok.verified, true);

  // change one character of the stored JSON (0.314716 -> 0.314717)
  const tampered = JSON.parse(JSON.stringify(payload).replace("0.314716", "0.314717"));
  const bad = await verifyPassport({ payload: tampered, sha256: signed.sha256, signature: signed.signature, publicKey });
  assert.equal(bad.verified, false);
  assert.equal(bad.hashMatches, false);

  // a signature from another key fails even when the hash matches
  const other = await keypair();
  const wrongKey = await verifyPassport({ payload, sha256: signed.sha256, signature: signed.signature, publicKey: other.publicKey });
  assert.equal(wrongKey.hashMatches, true);
  assert.equal(wrongKey.verified, false);
});

test("PostgREST errors map to HTTP errors without leaking SQL", () => {
  assert.equal(fromPostgrest({ code: "42501", message: 'new row violates row-level security policy for table "orders"' }).status, 403);
  assert.equal(fromPostgrest({ code: "42501", message: 'new row violates row-level security policy for table "orders"' }).message, "you do not have access to this");
  assert.equal(fromPostgrest({ code: "42501", message: "only a factory_admin can invite members" }).message, "only a factory_admin can invite members");
  assert.equal(fromPostgrest({ code: "PGRST116" }, "bill not found").status, 404);
  assert.equal(fromPostgrest({ code: "23505", message: 'duplicate key value violates unique constraint "x"' }).status, 409);
  const ck = fromPostgrest({ code: "23514", message: 'new row for relation "bills" violates check constraint "bills_approved_complete"' });
  assert.equal(ck.status, 422);
  assert.doesNotMatch(ck.message, /bills_approved_complete/);
  assert.equal(fromPostgrest({ code: "XX000", message: "boom at line 3" }).status, 500);
});

test("error responses use {error:{code,message}} and set Retry-After on 429", async () => {
  const e = Object.assign(new ApiError(429, "rate_limited", "limit is 60 writes per minute"), { retryAfter: 12 });
  const r = errorResponse(e);
  assert.equal(r.status, 429);
  assert.equal(r.headers.get("retry-after"), "12");
  assert.deepEqual(await r.json(), { error: { code: "rate_limited", message: "limit is 60 writes per minute" } });
  const crash = errorResponse(new Error("secret detail"));
  assert.equal(crash.status, 500);
  const { error } = await crash.json();
  assert.doesNotMatch(JSON.stringify(error), /secret detail/);
  assert.match(error.details.reference, /^[0-9a-f]{8}$/);
  assert.equal((await errorResponse(new TypeError("fetch failed")).json()).error.code, "service_unreachable");
});

test("database faults say what kind they are, without internals", () => {
  const kinds: [string, string, string][] = [["57014", "canceling statement", "timeout"], ["PGRST003", "x", "timeout"], ["40P01", "deadlock", "database_busy"],
    ["42703", "column secret_col does not exist", "database_outdated"], ["PGRST202", "x", "database_outdated"], ["53300", "too many clients", "database_unavailable"],
    ["PGRST001", "x", "database_unavailable"], ["", "TypeError: fetch failed", "database_unavailable"], ["", "name resolution failed", "database_unavailable"], ["XX000", "secret_col", "database_error"]];
  for (const [code, message, want] of kinds) {
    const e = fromPostgrest({ code, message });
    assert.equal(e.code, want, code);
    assert.equal(e.status, 500);
    assert.doesNotMatch(e.message, /secret_col/);
    assert.match((e.details as { reference: string }).reference, /^[0-9a-f]{8}$/);
  }
  assert.equal(fromPostgrest({ code: "22001", message: "x" }).status, 422);
});

test("an answer that is not ours still gives a reason", () => {
  assert.equal(clientError(502, null).code, "server_down");
  assert.equal(clientError(504, null).code, "timeout");
  assert.equal(clientError(413, "<html>").code, "too_large");
  assert.equal(clientError(418, null).code, "http_error");
  assert.equal(clientError(500, { error: { code: "internal", message: "m", details: { reference: "ab12cd34" } } }).reference, "ab12cd34");
});

test("every error code a service sends has a text in every language", () => {
  const root = new URL("../../../", import.meta.url).pathname;
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
    d.isDirectory() ? (["node_modules", ".next", ".venv", "test"].includes(d.name) ? [] : files(join(dir, d.name))) : /\.(ts|py)$/.test(d.name) ? [join(dir, d.name)] : []);
  const codes = new Set<string>(), signIn = new Set<string>();   // the account screens have texts of their own
  for (const f of ["apps/web/lib", "apps/web/app/api", "services/core/app", "supabase/functions"].flatMap((d) => files(join(root, d)))) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/(?:ApiError|fault|err|error)\(\s*\d{3},\s*"(\w+)"|"code": "(\w+)"/g)) (/api\/v1\/auth\/|auth-route/.test(f) ? signIn : codes).add(m[1] ?? m[2]);
  }
  assert.ok(codes.size > 30);
  for (const l of ["en", "bn"]) {
    const { errors } = JSON.parse(readFileSync(join(root, `apps/web/locales/${l}/common.json`), "utf8"));
    assert.deepEqual([...codes].filter((c) => !errors[c]), [], l);
    const auth = JSON.parse(readFileSync(join(root, `apps/web/locales/${l}/auth.json`), "utf8")).errors;
    // "fields" names the boxes to mend, and "bad_origin" never reaches this site's own pages
    assert.deepEqual([...signIn].filter((c) => !auth[c] && !["fields", "bad_origin"].includes(c)), [], l);
  }
});

test("cursor pagination round-trips and rejects junk", () => {
  const id = "00000000-0000-4000-8000-0000000000a1";
  const c = encodeCursor("2026-11-01T00:00:00+00:00", id);
  assert.deepEqual(decodeCursor(c), { value: "2026-11-01T00:00:00+00:00", id });
  assert.throws(() => decodeCursor("not-a-cursor"), (e: ApiError) => e.status === 400);
  assert.throws(() => decodeCursor(Buffer.from(JSON.stringify(["x", "1) or (true"])).toString("base64url")));
  assert.equal(
    afterCursorFilter("created_at", "desc", { value: "2026-11-01", id }),
    `created_at.lt."2026-11-01",and(created_at.eq."2026-11-01",id.lt.${id})`,
  );
  const rows = [1, 2, 3].map((i) => ({ id: `0000000${i}-0000-4000-8000-000000000000`, n: i }));
  const p = page(rows, 2, "n");
  assert.equal(p.data.length, 2);
  assert.deepEqual(decodeCursor(p.next_cursor!), { value: 2, id: rows[1].id });
  assert.equal(page(rows, 5, "n").next_cursor, null);
});

test("request schemas enforce the API rules", () => {
  assert.equal(InviteMember.safeParse({ email: "a@b.co", role: "auditor" }).success, false, "auditors need valid_until");
  assert.equal(InviteMember.safeParse({ email: "a@b.co", role: "auditor", valid_until: "2027-01-01T00:00:00Z" }).success, true);
  assert.equal(RegisterMeter.safeParse({ name: "Boiler", energy_source: "natural_gas", unit: "kWh" }).success, false);
  assert.equal(RegisterMeter.safeParse({ name: "Boiler", energy_source: "natural_gas", unit: "m3" }).success, true);
  assert.equal(UpdateRecommendation.safeParse({ status: "rejected" }).success, false, "reject needs a reason");
  assert.equal(UpdateRecommendation.safeParse({ status: "done" }).success, true);
  assert.equal(CreateOrder.safeParse({ po_number: "1", product: "x", pieces: 5, start_date: "2026-02-01", end_date: "2026-01-01" }).success, false);
  assert.equal(
    SetAllocations.safeParse({ allocations: [{ line_id: "10000000-0000-4000-8000-000000000002", period_start: "2026-11-02T00:00:00Z", period_end: "2026-11-01T00:00:00Z", machine_hours: 1 }] }).success,
    false,
  );
  const q = EmissionsQuery.parse({ from: "2026-09-01", to: "2026-12-01", group: "line,source,day" });
  assert.deepEqual(q.group, ["line", "source", "day"]);
  assert.equal(EmissionsQuery.safeParse({ from: "2026-09-01", to: "2026-12-01", group: "line,week" }).success, false);
  assert.equal(EmissionsQuery.safeParse({ from: "2020-01-01", to: "2026-12-01" }).success, false, "range cap");
});

const row = (status: PassportRow["status"]): PassportRow => ({
  id: "p1", order_id: payload.order.id, factory_id: payload.factory.id, version: 2, status, payload,
  sha256: status === "draft" ? null : "ab".repeat(32), signature: status === "draft" ? null : "sig", key_id: "gt-2026-12",
  public_slug: status === "draft" ? null : "AbCdEfGhIjKlMnOp", published_at: status === "draft" ? null : "2026-12-01T10:00:00Z",
  superseded_at: status === "superseded" ? "2026-12-02T10:00:00Z" : null, superseded_reason: status === "superseded" ? "late meter data" : null,
});

test("report.pdf is a valid one-page PDF for published, superseded and draft passports", async () => {
  process.env.PUBLIC_SITE_URL = "https://greenthread.example";
  for (const s of ["published", "superseded", "draft"] as const) {
    const bytes = await reportPdf(row(s));
    assert.equal(Buffer.from(bytes.slice(0, 5)).toString(), "%PDF-");
    const doc = await PDFDocument.load(bytes);
    assert.equal(doc.getPageCount(), 1);
    assert.match(doc.getTitle() ?? "", /PO-2026-0001/);
  }
});

test("report.json carries the signed payload and verification links", () => {
  process.env.PUBLIC_SITE_URL = "https://greenthread.example";
  const j = dppJson(row("published"));
  assert.equal(j.carbon_footprint.kg_co2e_per_unit, 0.314716);
  assert.equal(j.verification.verify_url, "https://greenthread.example/p/AbCdEfGhIjKlMnOp");
  assert.equal(j.verification.public_key_url, "https://greenthread.example/.well-known/greenthread-key");
  assert.deepEqual(j.passport.payload, payload);
  assert.equal(dppJson(row("draft")).verification.verified_by_signature, false);
});

test("pdfSafe keeps text drawable with standard fonts", () => {
  assert.equal(pdfSafe("CO₂e – “ok”"), 'CO2e - "ok"');
  assert.equal(pdfSafe("বাংলা"), "?????");
});

test("scheduler inputs: windows, 15-minute durations, decisions", () => {
  const load = { name: "Washer", power_kw: 45, duration_min: 90, usual_start: "10:00", earliest_start: "05:00", deadline: "16:00" };
  assert.equal(FlexibleLoadInput.safeParse(load).success, true);
  assert.equal(FlexibleLoadInput.parse({ ...load, deadline: undefined }).deadline, "24:00", "default: end of day");
  assert.equal(FlexibleLoadInput.safeParse({ ...load, duration_min: 50 }).success, false, "multiples of 15");
  assert.equal(FlexibleLoadInput.safeParse({ ...load, deadline: "04:00" }).success, false, "deadline after earliest start");
  assert.equal(FlexibleLoadInput.safeParse({ ...load, usual_start: "25:00" }).success, false);
  assert.equal(TariffInput.safeParse({ name: "T", peak_bdt_per_kwh: 14, offpeak_bdt_per_kwh: 10, peak_start: "18:00", peak_end: "18:00" }).success, false);
  assert.equal(DecideSchedule.safeParse({ status: "rejected" }).success, false, "rejection needs a reason");
  assert.equal(DecideSchedule.safeParse({ status: "accepted" }).success, true);
});

test("passport figures read the same from payload v1 (numbers) and v2 (provenance objects)", async () => {
  const { prov, sourceShares, val, weakest } = await import("../lib/figure.ts");
  assert.equal(val(12.5), 12.5);
  assert.equal(val({ value: 12.5, source_type: "measured", confidence: 0.97, source_ref: "meter:x" }), 12.5);
  assert.equal(prov(12.5), null);
  assert.equal(prov({ value: 1, source_type: "bill" })?.source_type, "bill");
  // v1 keys: metered = measured, filled = gap-filled (estimated), estimated = bills
  assert.deepEqual(sourceShares({ metered_share: 0.7, filled_share: 0.1, estimated_share: 0.2 }),
                   { measured: 0.7, bill: 0.2, estimated: 0.1, simulated: 0 });
  assert.deepEqual(sourceShares({ shares: { measured: 0.5, simulated: 0.5 } }), { measured: 0.5, bill: 0, estimated: 0, simulated: 0.5 });
  assert.equal(weakest({ measured: 0.9, bill: 0.05, estimated: 0.05, simulated: 0 }), "estimated", "a total is never stronger than its parts");
  assert.equal(weakest({ measured: 1, bill: 0, estimated: 0, simulated: 0 }), "measured");
});

test("report.json carries provenance for v2 payloads", () => {
  const v2 = { ...payload, schema: "greenthread.passport/2",
    emissions: { kg_co2e_total: { value: 100, source_type: "estimated", confidence: 0.8, source_ref: "order:x" },
                 kg_co2e_per_piece: { value: 0.1, source_type: "estimated", confidence: 0.8, source_ref: "order:x" } },
    data_quality: { score: 80, shares: { measured: 0.6, bill: 0, estimated: 0.4, simulated: 0 } } };
  const j = dppJson({ ...row("published"), payload: v2 });
  assert.equal(j.carbon_footprint.kg_co2e_per_unit, 0.1);
  assert.equal(j.carbon_footprint.provenance?.kg_co2e_total.source_type, "estimated");
  assert.equal(j.carbon_footprint.source_type_shares.estimated, 0.4);
});

test("allocation days become midnight in the factory's own time zone", async () => {
  const { nextDay, zonedMidnight } = await import("../lib/zoned.ts");
  assert.equal(zonedMidnight("2026-11-12", "Asia/Dhaka"), "2026-11-12T00:00:00+06:00");
  assert.equal(zonedMidnight("2026-11-12", "UTC"), "2026-11-12T00:00:00+00:00");
  assert.equal(zonedMidnight("2026-01-15", "America/New_York"), "2026-01-15T00:00:00-05:00");
  assert.equal(zonedMidnight("2026-07-15", "America/New_York"), "2026-07-15T00:00:00-04:00");   // summer time
  assert.equal(zonedMidnight("2026-03-10", "Asia/Kolkata"), "2026-03-10T00:00:00+05:30");
  assert.equal(nextDay("2026-11-26"), "2026-11-27");
  assert.equal(nextDay("2026-12-31"), "2027-01-01");
  // an allocation from 12 to 26 Nov in Dhaka is the same window the demo passport used
  assert.equal(new Date(zonedMidnight("2026-11-12", "Asia/Dhaka")).toISOString(), "2026-11-11T18:00:00.000Z");
  assert.equal(new Date(zonedMidnight(nextDay("2026-11-26"), "Asia/Dhaka")).toISOString(), "2026-11-26T18:00:00.000Z");
});

test("the last day of access and refusal hints", async () => {
  const { lastDay, nextDay, zonedMidnight } = await import("../lib/zoned.ts");
  // access ends at the midnight after the last day, in the factory's time zone
  assert.equal(lastDay(zonedMidnight(nextDay("2026-12-31"), "Asia/Dhaka"), "Asia/Dhaka"), "2026-12-31");
  assert.equal(fromPostgrest({ code: "42501", message: "x", hint: "own_role" }).code, "own_role");
  assert.equal(fromPostgrest({ code: "23514", message: "x", hint: "already_member" }).status, 422);
  assert.equal(fromPostgrest({ code: "42501", message: "x", hint: "Grant the required privileges" }).code, "forbidden");
});

test("a server page stops on a database fault, not on a refusal", () => {
  stopOnFault(null, undefined, { code: "42501", message: "no" });
  assert.throws(() => stopOnFault(null, { code: "", message: "name resolution failed" }), (e: { digest: string }) => /^database_unavailable\.[0-9a-f]{8}$/.test(e.digest));
});
