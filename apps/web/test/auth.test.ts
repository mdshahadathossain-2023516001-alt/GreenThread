// The rules behind the account screens (lib/auth-rules.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isBlocked } from "../lib/account-status.ts";
import { fromPostgrest } from "../lib/http.ts";
import { contentSecurityPolicy } from "../lib/csp.ts";
import { kindOf } from "../lib/file-type.ts";
import { needsCode } from "../lib/mfa.ts";
import { foreignOrigin } from "../lib/origin.ts";
import { afterCode, authMessage, callbackError, googleFailurePath, nameError, passwordProblems, refusal, resetLinkError, safeNext } from "../lib/auth-rules.ts";

test("next only ever leads into /app", () => {
  for (const ok of ["/app", "/app/", "/app/f/1?tab=x#y", "/app?x=1"]) assert.equal(safeNext(ok), ok);
  for (const bad of [null, undefined, "", "https://evil.example", "//evil.example", "/\\evil.example", "/apple", "/login",
    "/app/../login", "/app/%2e%2e/login", "/app\\..\\login", "/app/\n/x", "javascript:alert(1)", " /app"]) {
    assert.equal(safeNext(bad), "/app", String(bad));
  }
});

test("names are 2 to 80 characters", () => {
  assert.equal(nameError(" A "), "name_length");
  assert.equal(nameError("Al"), null);
  assert.equal(nameError("ক".repeat(80)), null);
  assert.equal(nameError("a".repeat(81)), "name_length");
});

test("a new password is told everything it still needs", () => {
  assert.deepEqual(passwordProblems(""), ["length", "upper", "lower", "digit", "symbol"]);
  assert.deepEqual(passwordProblems("green-thread-1"), ["upper"]);
  assert.deepEqual(passwordProblems("GREEN-THREAD-1"), ["lower"]);
  assert.deepEqual(passwordProblems("Green-Thread"), ["digit"]);
  assert.deepEqual(passwordProblems("Green Thread 1"), ["symbol"], "a space is not a symbol for Supabase");
  assert.deepEqual(passwordProblems("Aa1!aaa"), ["length"]);
  assert.deepEqual(passwordProblems("Aa1!" + "ক".repeat(22)), []);
  assert.deepEqual(passwordProblems("Aa1!" + "ক".repeat(23)), ["long"]);
  // the set Supabase names in its own message
  for (const c of "!@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~") assert.deepEqual(passwordProblems(`Greenthread1${c}`), [], c);
  for (const l of ["en", "bn"]) {
    const d = JSON.parse(readFileSync(new URL(`../locales/${l}/auth.json`, import.meta.url), "utf8"));
    for (const k of passwordProblems("")) assert.equal(typeof d.password_needs[k], "string");
    assert.match(d.errors.password_needs, /\{\{list\}\}/);
  }
});

test("every error has a message in both languages", () => {
  const cases = { invalid_credentials: "failed", email_not_confirmed: "not_confirmed", user_already_exists: "exists", email_exists: "exists",
    weak_password: "password_weak", same_password: "password_same", otp_expired: "link_invalid", over_email_send_rate_limit: "email_limit", email_address_invalid: "email_invalid",
    signup_disabled: "signup_closed", user_banned: "account_blocked",
    over_request_rate_limit: "rate_limited", provider_email_needs_verification: "google_unverified", unexpected_failure: "generic",
    bad_jwt: "session_ended", insufficient_aal: "code_needed", request_timeout: "auth_timeout" };
  for (const [code, message] of Object.entries(cases)) {
    assert.equal(authMessage({ code }), message);
    for (const l of ["en", "bn"]) {
      const d = JSON.parse(readFileSync(new URL(`../locales/${l}/auth.json`, import.meta.url), "utf8"));
      assert.equal(typeof d.errors[message], "string", `${l}: ${message}`);
    }
  }
  assert.equal(authMessage({ status: 429 }), "rate_limited");
  assert.equal(authMessage({ name: "AuthRetryableFetchError", status: 0 }), "offline");
  assert.equal(authMessage({ name: "AuthRetryableFetchError", status: 503 }), "auth_down");
  assert.equal(authMessage({ code: "weak_password", reasons: ["pwned"] }), "password_leaked");
  assert.equal(authMessage({ code: "over_email_send_rate_limit", message: "For security purposes, you can only request this after 41 seconds." }), "email_too_soon");
});

test("sign-up sends a name and never a role", () => {
  const src = readFileSync(new URL("../components/auth/SignupForm.tsx", import.meta.url), "utf8");
  assert.match(src, /data: \{ name: name\.trim\(\) \}/);
  assert.doesNotMatch(src, /role\s*:/);
});

test("Google sign-in problems lead to the sign-in page with the right message", () => {
  const path = (q: string) => googleFailurePath(new URLSearchParams(q));
  assert.equal(path("error=access_denied&error_description=x"), "/login");
  assert.equal(path("error=access_denied&error_code=provider_email_needs_verification"), "/login?error=google_unverified");
  assert.equal(path("error=server_error&error_code=unexpected_failure"), "/login?error=google");
  assert.equal(callbackError("google_unverified"), "google_unverified");
  assert.equal(callbackError("google"), "google_failed");
  assert.equal(callbackError("link"), "link_used");
  assert.equal(resetLinkError("link"), "link_invalid");
  assert.equal(resetLinkError("browser"), "link_browser");
  assert.equal(resetLinkError("x"), null);
  for (const r of ["wrong_password", "no_account", "no_password", "rate_limited"]) assert.equal(refusal(r), r);
  for (const r of [null, true, "generic", "<script>"]) assert.equal(refusal(r), null);
  assert.equal(callbackError("<script>"), null);
});

test("only suspended and banned accounts are blocked", () => {
  for (const s of ["suspended", "banned"]) assert.equal(isBlocked(s), true);
  for (const s of ["active", "restricted", "", null, undefined, true]) assert.equal(isBlocked(s), false, String(s));
});

test("a change refused because of the account's status says so", () => {
  const restricted = fromPostgrest({ code: "42501", message: "Your account is restricted.", hint: "account_restricted" });
  assert.deepEqual([restricted.status, restricted.code, restricted.message], [403, "account_restricted", "Your account is restricted."]);
  assert.equal(fromPostgrest({ code: "42501", message: "Your account is blocked.", hint: "account_blocked" }).code, "account_blocked");
  assert.equal(fromPostgrest({ code: "42501", message: "new row violates row-level security policy" }).code, "forbidden");
});

const token = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
test("two-step sign-in asks for the code only when it is on and not entered yet", () => {
  const on = { factors: [{ status: "verified" }] };
  assert.equal(needsCode(on, token({ aal: "aal1" })), true);
  assert.equal(needsCode(on, token({ aal: "aal2", name: "রিয়াদ" })), false);
  assert.equal(needsCode(on, "nonsense"), true);
  assert.equal(needsCode(on, undefined), true);
  assert.equal(needsCode({ factors: [{ status: "unverified" }] }, token({ aal: "aal1" })), false);
  assert.equal(needsCode({}, token({ aal: "aal1" })), false);
  assert.equal(afterCode("/reset-password"), "/reset-password");
  assert.equal(afterCode("//evil.example"), "/app");
});

test("writes from another site are refused", () => {
  const h = (o: Record<string, string>) => new Headers({ host: "app.example", ...o });
  const site = "https://greenthread.example";
  for (const ok of [{}, { origin: "https://app.example" }, { origin: site }, { origin: "https://preview.example", "x-forwarded-host": "preview.example" }]) {
    assert.equal(foreignOrigin(h(ok), site), false, JSON.stringify(ok));
  }
  for (const bad of ["https://evil.example", "null", "", "https://app.example.evil.example", "https://app.example:8443", "http://greenthread.example"]) {
    assert.equal(foreignOrigin(h({ origin: bad }), site), true, bad);
  }
});

test("the page policy allows only this site, its nonce and Supabase", () => {
  const p = contentSecurityPolicy({ nonce: "abc", supabaseUrl: "https://x.supabase.co/" });
  assert.match(p, /script-src 'self' 'nonce-abc' 'strict-dynamic';/);
  assert.match(p, /connect-src 'self' https:\/\/x\.supabase\.co wss:\/\/x\.supabase\.co;/);
  assert.match(p, /frame-ancestors 'none'/);
  assert.doesNotMatch(p, /unsafe-eval|script-src[^;]*unsafe-inline|\*/);
});

test("a file is what its first bytes say", () => {
  const b = (...x: (string | number)[]) => Uint8Array.from(x.flatMap((v) => (typeof v === "string" ? [...Buffer.from(v)] : [v])));
  assert.equal(kindOf(b("%PDF-1.7")), "pdf");
  assert.equal(kindOf(b("\n\n%PDF-1.4")), "pdf");
  assert.equal(kindOf(b(0x89, "PNG\r\n", 0x1a, "\n")), "png");
  assert.equal(kindOf(b(0xff, 0xd8, 0xff, 0xe0)), "jpg");
  assert.equal(kindOf(b("RIFF", 1, 2, 3, 4, "WEBPVP8 ")), "webp");
  assert.equal(kindOf(b("PK", 3, 4)), "zip");
  assert.equal(kindOf(b("ts,value\n২০২৬,১")), "text");
  assert.equal(kindOf(b(0xff, 0xfe, "t", 0)), "text");
  for (const bad of [b("MZ", 0x90), b(0x7f, "ELF", 0, 0), b()]) assert.equal(kindOf(bad), "unknown");
});
