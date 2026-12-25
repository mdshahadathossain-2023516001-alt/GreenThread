#!/usr/bin/env node
// Browser test of the account forms and both emails on a LOCAL stack (never the hosted one):
//   SUPABASE_ANON_KEY=... node scripts/e2e_auth.mjs
// Needs Playwright with Chromium (npm i -g playwright), the web app and `supabase start` with
// supabase/config.toml as it is. WEB_URL, SUPABASE_URL and MAILPIT_URL override the local
// defaults. SHOTS=<folder> also saves the five pages at 375 and 1280 px in both languages.
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const { chromium } = createRequire(import.meta.url)("playwright");
const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const SB = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const MAIL = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";
const KEY = process.env.SUPABASE_ANON_KEY;
const SHOTS = process.env.SHOTS;
if (!KEY) throw new Error("set SUPABASE_ANON_KEY");
if (!["localhost", "127.0.0.1"].includes(new URL(SB).hostname)) throw new Error("local stack only");

const run = Date.now().toString(36);
const FIRST = "First-password-1", SECOND = "Second-password-2";
let failed = 0;
const ok = (name, pass, extra = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"}  ${name}${!pass && extra !== "" ? `: ${JSON.stringify(extra)}` : ""}`); };

const browser = await chromium.launch();
/** A page in a browser of its own: no cookies from any other page. */
async function fresh(options = {}) {
  const p = await (await browser.newContext({ reducedMotion: "reduce", ...options })).newPage();
  p.setDefaultTimeout(15000);
  return p;
}
const main = (p) => p.locator("main").innerText();
const pass = (p, n = 0) => p.locator("input[autocomplete=new-password], input[autocomplete=current-password]").nth(n);
const send = (p) => p.locator("button[type=submit]");
// error lines carry a hidden "Error" or an icon beside the text, so a part of the line is enough
const says = async (p, text) => { const at = p.locator("main").getByText(text).filter({ visible: true }).first(); return at.waitFor({ timeout: 6000 }).then(() => true, () => false); };
const focused = (p) => p.evaluate(() => document.activeElement?.getAttribute("autocomplete"));
async function mailLinks(to, kind, count = 1) {
  for (let i = 0; i < 40; i++) {
    const found = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)).json();
    const links = [];
    for (const m of found.messages ?? []) {
      const { HTML } = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
      const link = [...HTML.matchAll(/href="([^"]+)"/g)].map((x) => x[1].replaceAll("&amp;", "&")).find((x) => x.includes(kind));
      if (link) links.push(link);
    }
    if (links.length >= count) return links;   // newest first
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`no ${kind} email for ${to}`);
}
async function signUp(email) {
  const p = await fresh();
  await p.goto(`${WEB}/signup`);
  await p.fill("input[autocomplete=name]", "Rahim Uddin");
  await p.fill("input[type=email]", email);
  await pass(p, 0).fill(FIRST);
  await pass(p, 1).fill(FIRST);
  await send(p).click();
  await p.waitForURL(/check-email/);
  return p;
}
async function signIn(p, email, password) {
  await p.goto(`${WEB}/login`);
  await p.fill("input[type=email]", email);
  await pass(p).fill(password);
  await send(p).click();
}

// ---- sign-up: every mistake has its own message
async function signUpForm() {
  const p = await fresh();
  await p.goto(`${WEB}/signup`);
  const met = () => p.locator("li[data-met=true]").count();
  ok("the button waits for every password rule", await send(p).isDisabled() && await met() === 0);
  await pass(p).fill("a");
  await pass(p).blur();
  for (const m of ["Password must be at least 8 characters.", "Please add a capital letter (A-Z).", "Please add a number (0-9).", "Please add a special character, like ! @ # $."]) ok(`weak password: ${m}`, await says(p, m));
  ok("one rule met, one tick", await met() === 1);
  await pass(p).fill("AAAAAAA1!");
  ok("weak password: Please add a small letter (a-z).", await says(p, "Please add a small letter (a-z).") && await met() === 4 && await send(p).isDisabled());
  await pass(p).fill("Aa1!" + "a".repeat(70));
  ok("a password over Supabase's limit", await says(p, "This password is too long. Please use a shorter one."));
  await pass(p).fill(FIRST);
  ok("all rules met: the button works and the messages are gone", await met() === 5 && await send(p).isEnabled() && await p.locator("main [role=alert]").count() === 0);
  await send(p).click();
  ok("empty name and email, and no second password", await says(p, "Please enter your name (2-80 characters).") && await says(p, "Please enter your email.") && await says(p, "Passwords do not match."));
  ok("the first wrong box has the focus", await focused(p) === "name", await focused(p));
  await p.fill("input[autocomplete=name]", "Rahim");
  await p.fill("input[type=email]", "name@example");
  await send(p).click();
  ok("a misspelled email", await says(p, "Please enter a valid email, like name@example.com.") && await focused(p) === "email");
  await p.getByRole("button", { name: "Show the password" }).first().click();
  ok("show and hide the password", await pass(p).getAttribute("type") === "text" && await pass(p).inputValue() === FIRST);
  await p.getByRole("button", { name: "Hide the password" }).click();
  await p.fill("input[type=email]", `x-${run}@example.test`);
  await pass(p, 1).fill(FIRST);
  await p.route("**/api/v1/auth/sign-up", (r) => r.abort());
  await send(p).click();
  ok("no connection says so; the name and email stay, the password goes", await says(p, "We couldn't reach the server. Check your connection and try again.")
    && await p.inputValue("input[type=email]") === `x-${run}@example.test` && await pass(p).inputValue() === "");
  const api = (body) => fetch(`${WEB}/api/v1/auth/sign-up`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => [r.status, (await r.json()).error]);
  const [status, error] = await api({ name: "x", email: "x", password: "weak" });
  ok("the server checks the same rules", status === 422 && error.details.name[0] === "name" && error.details.email[0] === "email_format" && error.details.password.length === 4, error);
  const direct = await (await fetch(`${SB}/auth/v1/signup`, { method: "POST", headers: { apikey: KEY, "content-type": "application/json" }, body: JSON.stringify({ email: `y-${run}@example.test`, password: "no-capital-1" }) })).json();
  ok("and so does Supabase, when asked directly", direct.error_code === "weak_password", direct);
}

// ---- sign-up, the email, and the link in another browser
async function confirmation() {
  const email = `new-${run}@example.test`;
  const p = await signUp(email);
  const text = await main(p);
  ok("check-email shows the address, a way to change it, and Mailpit", text.includes(email) && /Wrong email\? Change it/.test(text) && text.includes("Mailpit"), text);
  ok("resend waits a minute", /Resend email in \d+ s/.test(text) && await p.getByRole("button", { name: /Resend email/ }).isDisabled());
  const other = await fresh();
  await signIn(other, email, FIRST);
  ok("signing in before confirming", await says(other, "Please confirm your email first. Check your inbox and spam folder."));
  await new Promise((r) => setTimeout(r, 1100));   // the local limit between two emails
  await other.getByRole("button", { name: "Resend confirmation email" }).click();
  await other.waitForURL(/check-email/);
  const [link] = await mailLinks(email, "type=email", 2);
  ok("the link is this site's own page with a token hash", link.startsWith(`${WEB}/auth/confirm?token_hash=`), link);
  const phone = await fresh();
  await phone.goto(link);
  await phone.waitForURL(/\/app$/);
  ok("the link signs in, in a browser that never saw the sign-up", /No order is shared with you yet|catalogue|Products/i.test(await main(phone)), phone.url());
  const again = await fresh();
  await again.goto(link);
  ok("the same link a second time", /\/login/.test(again.url()) && /This link is invalid or has expired\. Please request a new one\./.test(await main(again)) && !again.url().includes("error_description"), again.url());
  const twice = await fresh();
  await twice.goto(`${WEB}/signup`);
  await twice.fill("input[autocomplete=name]", "Rahim");
  await twice.fill("input[type=email]", email);
  await pass(twice, 0).fill(FIRST);
  await pass(twice, 1).fill(FIRST);
  await send(twice).click();
  ok("an email that already has an account", await says(twice, "An account with this email may already exist. Try signing in or resetting your password.") && await focused(twice) === "email");
  const plain = await fresh();
  await signIn(plain, email, FIRST);
  await plain.waitForURL(/\/app$/);
  await plain.goto(`${WEB}/reset-password`);
  ok("being signed in is not enough to choose a new password", /invalid or has expired/.test(await main(plain)));
  ok("nor for the server", (await plain.evaluate(() => fetch("/api/v1/auth/new-password", { method: "POST", headers: { "content-type": "application/json" }, body: '{"password":"Third-password-3"}' }).then((r) => r.status))) === 401);
  return { email, plain };
}

async function reset({ email, plain }) {
  const p = await fresh();
  await p.goto(`${WEB}/forgot-password`);
  await send(p).click();
  ok("forgot password: empty email", await says(p, "Please enter your email.") && await focused(p) === "email");
  await p.fill("input[type=email]", `nobody-${run}@example.test`);
  await send(p).click();
  ok("forgot password: no such account", await says(p, "No account uses this email. Check the spelling, or create an account."));
  await p.fill("input[type=email]", email);
  await send(p).click();
  await p.waitForURL(/check-email/);
  ok("forgot password: the link is on its way", await says(p, "A reset link is on its way. Check your spam folder too."));
  const [link] = await mailLinks(email, "type=recovery");
  const other = await fresh();
  await other.goto(link);
  await other.waitForURL(/reset-password/);
  ok("reset: the button waits for every rule", await send(other).isDisabled());
  await pass(other, 0).fill(FIRST);
  await pass(other, 1).fill("different");
  await send(other).click();
  ok("reset: passwords must match", await says(other, "Passwords do not match."));
  await pass(other, 1).fill(FIRST);
  await send(other).click();
  ok("reset: the old password again", await says(other, "Your new password must be different from your old one."));
  await pass(other, 0).fill(SECOND);
  await pass(other, 1).fill(SECOND);
  await send(other).click();
  await other.waitForURL(/login/);
  ok("reset: done", await says(other, "Your password has been changed. Please sign in."));
  await plain.goto(`${WEB}/app`);
  ok("reset: every other device is signed out", /\/login/.test(plain.url()), plain.url());
  await signIn(other, email, FIRST);
  ok("the old password no longer works", await says(other, "Incorrect email or password."));
  ok("after a refusal the email stays, the password goes", await other.inputValue("input[type=email]") === email && await pass(other).inputValue() === "");
  await signIn(other, email, SECOND);
  await other.waitForURL(/\/app$/);
  ok("the new password works", true);
  await p.goto(link);
  ok("a used reset link", /forgot-password/.test(p.url()) && await says(p, "This link is invalid or has expired. Please request a new one."), p.url());
}

// ---- sign-in, and the Google button
async function login() {
  const p = await fresh();
  await p.goto(`${WEB}/login`);
  ok("sign-in: the hint", await says(p, "Password must be at least 8 characters."));
  await send(p).click();
  ok("sign-in: empty boxes", await says(p, "Please enter your email.") && await says(p, "Please enter your password."));
  await p.fill("input[type=email]", "name@example.com");
  await pass(p).fill("short");
  await send(p).click();
  ok("sign-in: a short password", await p.locator("[role=alert]", { hasText: "Password must be at least 8 characters." }).isVisible() && await focused(p) === "current-password");
  await signIn(p, `nobody-${run}@example.test`, "long-enough");
  ok("sign-in: an unknown email gets the same answer as a wrong password", await says(p, "Incorrect email or password."));
  const { external } = await (await fetch(`${SB}/auth/v1/settings`, { headers: { apikey: KEY } })).json();
  for (const page of ["login", "signup"]) {
    await p.goto(`${WEB}/${page}`);
    ok(`Google is ${external.google ? "on: the button shows" : "off: no button"} on /${page}`, await p.getByRole("button", { name: "Continue with Google" }).count() === (external.google ? 1 : 0));
  }
}

async function shots(link) {
  mkdirSync(SHOTS, { recursive: true });
  await Promise.all([375, 1280].flatMap((width) => ["en", "bn"].map(async (lang) => {
    const p = await fresh({ viewport: { width, height: 900 }, deviceScaleFactor: 2 });
    await p.context().addCookies([{ name: "gt_lang", value: lang, url: WEB }, ...link]);
    for (const [name, path] of [["signup", "/signup"], ["login", "/login"], ["check-email", "/check-email?email=name%40example.com"], ["forgot-password", "/forgot-password"], ["reset-password", "/reset-password"]]) {
      await p.goto(`${WEB}${path}`, { waitUntil: "networkidle" });
      if (name === "signup") { await pass(p).fill("green1"); await pass(p).blur(); }
      if (name === "reset-password") await pass(p).fill("Greenthread1");
      const wide = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      if (wide > 0) ok(`${name} ${width} ${lang}: fits the screen`, false, wide);
      await p.screenshot({ path: `${SHOTS}/${name}-${width}-${lang}.png`, fullPage: true });
    }
  })));
}

const made = await Promise.all([confirmation(), signUpForm(), login()]);
await reset(made[0]);
if (SHOTS) {
  const email = `shots-${run}@example.test`;
  await (await fresh()).goto((await signUp(email), (await mailLinks(email, "type=email"))[0]));
  const p = await fresh();
  await p.goto(`${WEB}/forgot-password`);
  await p.fill("input[type=email]", email);
  await send(p).click();
  await p.waitForURL(/check-email/);
  await p.goto((await mailLinks(email, "type=recovery"))[0]);
  await shots((await p.context().cookies()).filter((c) => c.name !== "gt_lang"));
}
await browser.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
