// What the account forms accept (lib/validation/password.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PASSWORD_RULES, RULE_NAMES, email, fieldProblem, loginPassword, newPasswordBody, passwordProblems, personName, signUpBody } from "../lib/validation/password.ts";

const texts = (l: string) => JSON.parse(readFileSync(new URL(`../locales/${l}/auth.json`, import.meta.url), "utf8"));

test("each password rule passes and fails on its own", () => {
  assert.deepEqual(passwordProblems("Greenthread1!"), []);
  const breaks = { length: "Aa1!aaa", upper: "greenthread1!", lower: "GREENTHREAD1!", digit: "Greenthread!", symbol: "Greenthread1" };
  for (const k of RULE_NAMES) {
    assert.equal(PASSWORD_RULES[k]("Greenthread1!"), true, k);
    assert.equal(PASSWORD_RULES[k](breaks[k]), false, k);
    assert.deepEqual(passwordProblems(breaks[k]), [k]);
  }
  assert.deepEqual(passwordProblems(""), ["length", "upper", "lower", "digit", "symbol"]);
  assert.deepEqual(passwordProblems("short"), ["length", "upper", "digit", "symbol"]);
  assert.deepEqual(passwordProblems("Green Thread 1"), ["symbol"], "a space is not a symbol for Supabase");
});

test("the symbols are the ones Supabase names in its own message", () => {
  for (const c of "!@#$%^&*()_+-=[]{};'\\:\"|<>?,./`~") assert.deepEqual(passwordProblems(`Greenthread1${c}`), [], c);
});

test("a password is at most 72 bytes, Supabase's limit", () => {
  assert.deepEqual(passwordProblems("Aa1!" + "a".repeat(68)), []);
  assert.deepEqual(passwordProblems("Aa1!" + "a".repeat(69)), ["long"]);
  assert.deepEqual(passwordProblems("Aa1!" + "ক".repeat(22)), []);
  assert.deepEqual(passwordProblems("Aa1!" + "ক".repeat(23)), ["long"]);
});

test("signing in checks only that a password is there and long enough", () => {
  assert.equal(fieldProblem(loginPassword, ""), "password_empty");
  assert.equal(fieldProblem(loginPassword, "Aa1!aaa"), "password_length");
  assert.equal(fieldProblem(loginPassword, "greenthread-demo"), null, "an older password without a capital");
});

test("emails and names", () => {
  for (const x of ["", "   "]) assert.equal(fieldProblem(email, x), "email_empty");
  for (const x of ["name", "name@", "@example.com", "name@example", "na me@example.com"]) assert.equal(fieldProblem(email, x), "email_format", x);
  for (const x of ["name@example.com", " name@example.com "]) assert.equal(fieldProblem(email, x), null, x);
  for (const x of ["", " A ", "a".repeat(81)]) assert.equal(fieldProblem(personName, x), "name");
  for (const x of ["Al", "ক".repeat(80)]) assert.equal(fieldProblem(personName, x), null);
});

test("the server keeps a name, an email and a password, never a role", () => {
  const r = signUpBody.safeParse({ name: " Rahim ", email: " r@example.com ", password: "Greenthread1!", role: "factory_admin", data: { role: "x" } });
  assert.deepEqual(r.data, { name: "Rahim", email: "r@example.com", password: "Greenthread1!" });
  for (const bad of [null, {}, { name: "Al", email: "x", password: "Greenthread1!" }, { name: "Al", email: "a@example.com", password: "weak" }]) assert.equal(signUpBody.safeParse(bad).success, false);
  assert.equal(newPasswordBody.safeParse({ password: "greenthread1!" }).success, false);
});

test("every mistake has its own message in both languages", () => {
  for (const l of ["en", "bn"]) {
    const d = texts(l);
    for (const k of RULE_NAMES) assert.equal(typeof d.password_rule[k], "string");
    const all = [...RULE_NAMES, "long", "mismatch"].map((k) => d.password_error[k]);
    all.push(...["email_empty", "email_format", "password_empty", "name"].map((k) => d.field[k]));
    assert.ok(all.every((x) => typeof x === "string"));
    assert.equal(new Set(all).size, all.length);
  }
});

test("Supabase's own settings ask for the same", () => {
  const toml = readFileSync(new URL("../../../supabase/config.toml", import.meta.url), "utf8");
  assert.match(toml, /^minimum_password_length = 8$/m);
  assert.match(toml, /^password_requirements = "lower_upper_letters_digits_symbols"$/m);
  assert.match(toml, /^enable_confirmations = true$/m);
});
