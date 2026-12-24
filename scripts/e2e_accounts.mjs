#!/usr/bin/env node
// Browser test of accounts, members and admin lockdown on a LOCAL stack (never the hosted one):
//   SUPABASE_ANON_KEY=... node scripts/e2e_accounts.mjs
// Needs Playwright with Chromium (npm i -g playwright), the web app, `supabase start` with
// enable_confirmations = true, the seed's demo users, an order with a published passport (scripts/demo_path.py) and Mailpit. WEB_URL, SUPABASE_URL and
// MAILPIT_URL override the local defaults. It makes three throwaway accounts per run.
import { createRequire } from "node:module";

const { chromium } = createRequire(import.meta.url)("playwright");
const WEB = process.env.WEB_URL ?? "http://localhost:3000";
const SB = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
const MAIL = process.env.MAILPIT_URL ?? "http://127.0.0.1:54324";
const KEY = process.env.SUPABASE_ANON_KEY;
const DEMO_PASSWORD = process.env.DEMO_PASSWORD ?? "greenthread-demo";
const FACTORY = "f0000000-0000-4000-8000-000000000001";
if (!KEY) throw new Error("set SUPABASE_ANON_KEY");
if (!["localhost", "127.0.0.1"].includes(new URL(SB).hostname)) throw new Error("local stack only");

const run = Date.now().toString(36);
let failed = 0;
const ok = (name, pass, extra = "") => { if (!pass) failed++; console.log(`${pass ? "ok  " : "FAIL"}  ${name}${!pass && extra !== "" ? `: ${JSON.stringify(extra)}` : ""}`); };

const browser = await chromium.launch();
async function newPage() {
  const p = await (await browser.newContext({ reducedMotion: "reduce" })).newPage();
  p.setDefaultTimeout(15000);
  return p;
}
const main = (p) => p.locator("main").innerText();
async function submitLogin(p, email, password) {
  await p.goto(`${WEB}/login`);
  await p.fill("input[type=email]", email);
  await p.fill("input[type=password]", password);
  await p.click("button[type=submit]");
}
async function signedIn(email, password = DEMO_PASSWORD) {
  const p = await newPage();
  await submitLogin(p, email, password);
  await p.waitForURL(/\/app/);
  return p;
}
/** The link in the newest email to `to` whose address contains `kind`. */
async function mailLink(to, kind) {
  for (let i = 0; i < 40; i++) {
    const found = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent(`to:${to}`)}`)).json();
    for (const m of found.messages ?? []) {
      const { HTML } = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
      const link = [...HTML.matchAll(/href="([^"]+)"/g)].map((x) => x[1].replaceAll("&amp;", "&")).find((x) => x.includes(kind));
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`no ${kind} email for ${to}`);
}
const call = (p, path, method = "GET", body) => p.evaluate(async ([u, m, b]) => {
  const r = await fetch(u, { method: m, headers: b ? { "content-type": "application/json" } : undefined, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json().catch(() => null);
  return { status: r.status, code: j?.error?.code, message: j?.error?.message, data: j?.data };
}, [`/api/v1${path}`, method, body]);

async function signUp(email, password) {
  const p = await newPage();
  await p.goto(`${WEB}/signup`);
  await p.fill("input[autocomplete=name]", `Test ${run}`);
  await p.fill("input[type=email]", email);
  await p.fill("input[type=password]", password);
  await p.click("button[type=submit]");
  await p.waitForURL(/check-email/);
  await p.goto(await mailLink(email, "type=email"));
  await p.waitForURL(/\/app/);
  return p;
}

// ---- sign-up, no factory yet, forgotten password
const person = `person-${run}@example.test`, outsiderEmail = `outsider-${run}@example.test`;
let [p, outsider, admin, energy] = await Promise.all([signUp(person, "first-password-1"), signUp(outsiderEmail, "first-password-1"),
  signedIn("admin@demo.greenthread.test"), signedIn("energy@demo.greenthread.test")]);
ok("a new account has no factory and is told what to do", /No order is shared with you yet[^]*ask its admin to invite you/.test(await main(p)), await main(p));

await p.context().close();
p = await newPage();
await p.goto(`${WEB}/forgot-password`);
await p.fill("input[type=email]", person);
await p.click("button[type=submit]");
await p.waitForURL(/check-email/);
await p.goto(await mailLink(person, "recovery"));
await p.locator("input[type=password]").nth(0).fill("second-password-2");
await p.locator("input[type=password]").nth(1).fill("second-password-2");
await p.click("button[type=submit]");
await p.waitForURL(/login\?reset=done/);
await submitLogin(p, person, "first-password-1");
await p.waitForSelector("main p[role=alert]");
ok("the old password stops working", /Incorrect email or password/.test(await main(p)));
await submitLogin(p, person, "second-password-2");
await p.waitForURL(/\/app/);
ok("the new password works", true);

// ---- every members route: 404 for outsiders, 403 for the wrong role
const members = `/factories/${FACTORY}/members`, invites = `/factories/${FACTORY}/invites`;
const list = (await call(admin, members)).data;
const id = (email) => list.find((m) => m.email === email)?.user_id;
const role = { role: "merchandiser" }, uid = id("energy@demo.greenthread.test");
const guarded = [[members, "POST", { email: "x@example.test", ...role }], [`${members}/${uid}`, "PATCH", role], [`${members}/${uid}`, "DELETE"],
  [invites, "GET"], [`${invites}/${uid}`, "DELETE"], [`${invites}/${uid}/resend`, "POST"]];
const asOutsider = await Promise.all([[members, "GET"], ...guarded].map((g) => call(outsider, ...g)));
ok("outsiders get 404 on every members route", asOutsider.every((r) => r.status === 404), asOutsider);
const asEnergy = await Promise.all(guarded.map((g) => call(energy, ...g)));
ok("other roles get 403", asEnergy.every((r) => r.status === 403), asEnergy);
ok("but may read the member list", (await call(energy, members)).status === 200);

// ---- nobody becomes an admin through the app
const self = id("admin@demo.greenthread.test");
const [makeFactory, makeBuyer, inviteAdmin, promote, viaExtra, ownRole] = await Promise.all([
  call(outsider, "/factories", "POST", { name: "Mine" }), call(outsider, "/buyer-orgs", "POST", { name: "Real Brand" }),
  call(admin, members, "POST", { email: outsiderEmail, role: "factory_admin" }), call(admin, `${members}/${uid}`, "PATCH", { role: "factory_admin" }),
  call(admin, `${members}/${uid}`, "PATCH", { role: "merchandiser", extra_roles: ["factory_admin"] }), call(admin, `${members}/${self}`, "PATCH", role)]);
ok("factories and buyer organisations cannot be made in the app", [makeFactory, makeBuyer].every((r) => r.status === 403 && r.code === "managed_by_team"), [makeFactory, makeBuyer]);
ok("admin roles are refused with the team message", [inviteAdmin, promote, viaExtra].every((r) => r.status === 403 && r.message === "Admin roles are managed by the GreenThread team."), [inviteAdmin, promote, viaExtra]);
ok("nobody changes their own role", ownRole.status === 403 && ownRole.code === "own_role", ownRole);
const token = async (email) => (await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: KEY, "content-type": "application/json" },
  body: JSON.stringify({ email, password: DEMO_PASSWORD }) })).json()).access_token;
const jwt = await token("admin@demo.greenthread.test");
const direct = (path, method, body) => fetch(`${SB}/rest/v1/${path}`, { method, headers: { apikey: KEY, authorization: `Bearer ${jwt}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.status);
const raw = await Promise.all([direct(`factory_members?user_id=eq.${uid}`, "PATCH", { role: "factory_admin" }), direct(`factory_members?user_id=eq.${uid}`, "PATCH", { extra_roles: ["factory_admin"] }),
  direct("factory_invites", "POST", { factory_id: FACTORY, email: "x@example.test", role: "merchandiser" }), direct("platform_admins", "POST", { user_id: self }),
  direct("rpc/create_factory", "POST", { p_name: "Mine" }), direct("rpc/grant_factory_admin", "POST", { p_factory: FACTORY, p_email: outsiderEmail })]);
ok("direct calls to Supabase are refused", raw.every((s) => s === 403), raw);

// ---- the Members screen
await admin.goto(`${WEB}/app/f/${FACTORY}/settings`);
await admin.getByRole("tab", { name: "Members" }).click();
const row = (email) => admin.getByRole("row").filter({ hasText: email });
await row("admin@demo.greenthread.test").waitFor();
ok("admins are locked", /Managed by the GreenThread team/.test(await row("admin@demo.greenthread.test").innerText()) && await row("admin@demo.greenthread.test").getByRole("button").count() === 0);
ok("the list fits a 1280 px screen, buttons included", await admin.locator("table").first().evaluate((e) => e.parentElement.scrollWidth <= e.parentElement.clientWidth));
ok("the role list offers no admin role", !/admin/i.test(await admin.locator("form select").first().innerText()));
await admin.fill("input[type=email]", person);
await admin.getByRole("button", { name: "Invite", exact: true }).click();
await admin.getByRole("button", { name: `Cancel invite: ${person}` }).waitFor();
const asked = await Promise.all([person, `nobody-${run}@example.test`].map((email) => call(admin, members, "POST", { email, role: "energy_manager" })));
ok("the admin gets the same answer with or without an account", asked.every((r) => r.status === 201 && r.data.status === "invited" && Object.keys(r.data).length === 3), asked);
ok("nobody is added without agreeing", !(await call(admin, members)).data.some((m) => m.email === person));
await p.goto(`${WEB}/app`);
await p.getByRole("button", { name: /^Accept/ }).click();
await p.waitForURL(/\/app\/f\//);
await admin.reload();
await admin.getByRole("tab", { name: "Members" }).click();
await row(person).waitFor();
await admin.getByRole("button", { name: `Change role: ${person}` }).click();
const dialog = admin.getByRole("dialog");
await dialog.locator("select").selectOption("merchandiser");
await dialog.locator("input[type=checkbox]").check();
ok("the dialog names the person and the new role", (await dialog.innerText()).includes(`Test ${run} will be: Merchandiser + Compliance officer.`), await dialog.innerText());
await dialog.getByRole("button", { name: "Confirm change" }).click();
await row(person).getByText("Merchandiser + Compliance officer").waitFor();
ok("the change shows in the list", true);
await p.goto(`${WEB}/app`);
await p.waitForURL(/\/app\/f\//);
await p.goto(`${WEB}/app/f/${FACTORY}/settings`);
await p.getByRole("tab", { name: "Members" }).click();
await p.getByRole("row").filter({ hasText: "admin@demo.greenthread.test" }).waitFor();
ok("other members see the list without buttons", await p.getByRole("button", { name: /Change role|Remove/ }).count() === 0 && await p.getByRole("button", { name: "Invite", exact: true }).count() === 0);
await admin.getByRole("button", { name: `Remove: ${person}` }).click();
await admin.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
await row(person).waitFor({ state: "detached" });
await p.goto(`${WEB}/app/f/${FACTORY}`);
ok("a removed member loses access at once", !(await p.locator("body").innerText()).includes("Demo Knit Composite Ltd"));

// ---- everyone is a buyer: a factory admin shares an order with an email
const shopper = `buyer-${run}@example.test`, b = await signUp(shopper, "first-password-1");
await b.goto(`${WEB}/app`);
await b.getByText("No order is shared with you yet").waitFor();
ok("a new account is a buyer who sees nothing yet", (await main(b)).includes(shopper));
const shared = (await call(admin, `/factories/${FACTORY}/orders?limit=100`)).data;
const details = await Promise.all(shared.map((o) => call(admin, `/orders/${o.id}/footprint`)));
const order = shared.find((_, i) => details[i].data?.passport?.status === "published");
if (!order) throw new Error("needs an order with a published passport: run scripts/demo_path.py first");
const share = `/orders/${order.id}/share`;
ok("only a factory admin shares an order", (await call(energy, share, "POST", { buyer_email: shopper })).status >= 403 && (await call(b, share, "POST", { buyer_email: shopper })).status === 404);
ok("one buyer at a time", (await call(admin, share, "POST", {})).status === 422);
await admin.goto(`${WEB}/app/f/${FACTORY}/orders/${order.id}`);
await admin.getByLabel("Buyer’s email").fill(shopper.toUpperCase());
await admin.getByRole("button", { name: "Share", exact: true }).click();
await admin.getByRole("button", { name: `Stop sharing: ${shopper}` }).waitFor();
await b.goto(`${WEB}/app`);
await b.getByRole("link", { name: "Open the passport" }).waitFor();
ok("the buyer sees the order", (await main(b)).includes(order.po_number));
const [pdf, others] = await Promise.all([b.request.get(`${WEB}/api/v1/orders/${order.id}/report.pdf`), call(outsider, "/buyer/orders")]);
ok("and its report; nobody else does", pdf.status() === 200 && others.data.length === 0, [pdf.status(), others]);
ok("a buyer cannot see who else it is shared with", (await call(b, share)).status === 404);
await admin.getByRole("button", { name: `Stop sharing: ${shopper}` }).click();
await admin.getByRole("dialog").getByRole("button", { name: "Stop sharing", exact: true }).click();
await admin.getByRole("button", { name: `Stop sharing: ${shopper}` }).waitFor({ state: "detached" });
await b.goto(`${WEB}/app`);
await b.getByText("No order is shared with you yet").waitFor();
ok("until the factory stops sharing", (await call(b, share)).status === 404);

await browser.close();
console.log(failed ? `\n${failed} FAILED` : "\nAll passed");
process.exit(failed ? 1 : 0);
