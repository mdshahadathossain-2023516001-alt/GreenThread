// The rules behind the account screens (lib/auth-rules.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isBlocked } from "../lib/account-status.ts";
import { fromPostgrest } from "../lib/http.ts";
import { contentSecurityPolicy } from "../lib/csp.ts";
import { kindOf } from "../lib/file-type.ts";
import { needsCode, tokenClaim } from "../lib/mfa.ts";
import { foreignOrigin } from "../lib/origin.ts";
import { afterCode, authMessage, callbackError, googleFailurePath, isAuthMessage, messageField, refusal, resetLinkError, safeNext } from "../lib/auth-rules.ts";

test("next only ever leads into /app", () => {
  for (const ok of ["/app", "/app/", "/app/f/1?tab=x#y", "/app?x=1"]) assert.equal(safeNext(ok), ok);
  for (const bad of [null, undefined, "", "https://evil.example", "//evil.example", "/\\evil.example", "/apple", "/login",
    "/app/../login", "/app/%2e%2e/login", "/app\\..\\login", "/app/\n/x", "javascript:alert(1)", " /app"]) {
    assert.equal(safeNext(bad), "/app", String(bad));
  }
});

test("every error code has its message in both languages", () => {
  const cases = {
    invalid_credentials: ["failed", "Incorrect email or password."],
    email_not_confirmed: ["not_confirmed", "Please confirm your email first. Check your inbox and spam folder."],
    user_already_exists: ["exists", "An account with this email may already exist. Try signing in or resetting your password."],
    email_exists: ["exists"], weak_password: ["password_weak"],
    over_email_send_rate_limit: ["rate_limited", "Too many attempts. Please wait a few minutes and try again."],
    over_request_rate_limit: ["rate_limited"],
    same_password: ["password_same", "Your new password must be different from your old one."],
    otp_expired: ["link_invalid", "This link is invalid or has expired. Please request a new one."],
    request_timeout: ["offline", "We couldn't reach the server. Check your connection and try again."],
    email_address_invalid: ["email_invalid"], signup_disabled: ["signup_closed"], user_banned: ["account_blocked"],
    provider_email_needs_verification: ["google_unverified"], bad_jwt: ["session_ended"], insufficient_aal: ["code_needed"],
    a_code_from_the_future: ["generic"],
  };
  const texts = Object.fromEntries(["en", "bn"].map((l) => [l, JSON.parse(readFileSync(new URL(`../locales/${l}/auth.json`, import.meta.url), "utf8")).errors]));
  for (const [code, [message, en]] of Object.entries(cases)) {
    assert.equal(authMessage({ code }), message, code);
    assert.ok(isAuthMessage(message));
    if (en) assert.equal(texts.en[message], en);
    assert.match(texts.bn[message], /[\u0980-\u09ff]/);
  }
  assert.equal(authMessage({ status: 429 }), "rate_limited");
  assert.equal(authMessage({ name: "AuthRetryableFetchError", status: 0 }), "offline");
  assert.equal(authMessage({ name: "AuthRetryableFetchError", status: 503 }), "offline");
  assert.equal(authMessage({ code: "unexpected_failure", status: 500 }), "offline");
  assert.equal(authMessage({ code: "weak_password", reasons: ["pwned"] }), "password_leaked");
  assert.equal(messageField("exists"), "email");
  assert.equal(messageField("password_same"), "password");
  assert.equal(messageField("failed"), null, "a refused sign-in belongs to neither field");
});

test("sign-up sends a name and never a role", () => {
  const form = readFileSync(new URL("../components/auth/SignupForm.tsx", import.meta.url), "utf8");
  const server = readFileSync(new URL("../app/api/v1/auth/sign-up/route.ts", import.meta.url), "utf8");
  assert.match(form, /send\("sign-up", \{ name, email, password: pw\.password \}\)/);
  assert.match(server, /data: \{ name \}/);
  for (const src of [form, server]) assert.doesNotMatch(src, /role\s*:/);
});

test("Google sign-in problems lead to the sign-in page with the right message", () => {
  const path = (q: string) => googleFailurePath(new URLSearchParams(q));
  assert.equal(path("error=access_denied&error_description=x"), "/login");
  assert.equal(path("error=access_denied&error_code=provider_email_needs_verification"), "/login?error=google_unverified");
  assert.equal(path("error=server_error&error_code=unexpected_failure"), "/login?error=google");
  assert.equal(callbackError("google_unverified"), "google_unverified");
  assert.equal(callbackError("google"), "google_failed");
  assert.equal(callbackError("link"), "link_invalid");
  assert.equal(resetLinkError("link"), "link_invalid");
  assert.equal(resetLinkError("browser"), "link_browser");
  assert.equal(resetLinkError("x"), null);
  for (const r of ["no_account", "rate_limited"]) assert.equal(refusal(r), r);
  for (const r of [null, true, "generic", "wrong_password", "<script>"]) assert.equal(refusal(r), null);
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
  assert.equal(tokenClaim(token({ session_id: "s1" }), "session_id"), "s1");
  assert.equal(tokenClaim("nonsense", "session_id"), null);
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
