// The rules behind the account screens (lib/auth-rules.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { authMessage, nameError, passwordError, safeNext } from "../lib/auth-rules.ts";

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

test("passwords are at least 8 characters and at most 72 bytes", () => {
  assert.equal(passwordError("1234567"), "password_short");
  assert.equal(passwordError("12345678"), null);
  assert.equal(passwordError("a".repeat(72)), null);
  assert.equal(passwordError("a".repeat(73)), "password_long");
  assert.equal(passwordError("ক".repeat(24)), null);
  assert.equal(passwordError("ক".repeat(25)), "password_long");
});

test("every error has a message in both languages", () => {
  const cases = { invalid_credentials: "failed", email_not_confirmed: "not_confirmed", user_already_exists: "exists", email_exists: "exists",
    weak_password: "password_weak", same_password: "password_same", otp_expired: "link_invalid", over_email_send_rate_limit: "rate_limited",
    over_request_rate_limit: "rate_limited", unexpected_failure: "generic" };
  for (const [code, message] of Object.entries(cases)) {
    assert.equal(authMessage({ code }), message);
    for (const l of ["en", "bn"]) {
      const d = JSON.parse(readFileSync(new URL(`../locales/${l}/auth.json`, import.meta.url), "utf8"));
      assert.equal(typeof d.errors[message], "string", `${l}: ${message}`);
    }
  }
  assert.equal(authMessage({ status: 429 }), "rate_limited");
});

test("sign-up sends a name and never a role", () => {
  const src = readFileSync(new URL("../app/(auth)/signup/page.tsx", import.meta.url), "utf8");
  assert.match(src, /data: \{ name: name\.trim\(\) \}/);
  assert.doesNotMatch(src, /role\s*:/);
});
