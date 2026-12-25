#!/usr/bin/env node
// Browser test of accounts, members, admin lockdown and sign-in security on a LOCAL stack (never the hosted one):
//   SUPABASE_ANON_KEY=... node scripts/e2e_accounts.mjs
// Needs Playwright with Chromium (npm i -g playwright), the web app, `supabase start` with
// enable_confirmations = true and [auth.mfa.totp] on, the seed's demo users, an order with a published passport (scripts/demo_path.py) and Mailpit. WEB_URL, SUPABASE_URL and
// MAILPIT_URL override the local defaults. It makes three throwaway accounts per run. With SUPABASE_SERVICE_ROLE_KEY
// (the local one) it also makes a GreenThread team admin and a throwaway factory, and tests the Factories screen.
import { createHmac } from "node:crypto";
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

const cspErrors = [];
const browser = await chromium.launch();
async function newPage() {
  const p = await (await browser.newContext({ reducedMotion: "reduce" })).newPage();
  p.setDefaultTimeout(15000);
  p.on("console", (m) => /content.security.policy/i.test(m.text()) && cspErrors.push(`${p.url()}: ${m.text().slice(0, 200)}`));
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
  await p.locator("input[type=password]").nth(0).fill(password);
  await p.locator("input[type=password]").nth(1).fill(password);
  await p.click("button[type=submit]");
  await p.waitForURL(/check-email/);
  await p.goto(await mailLink(email, "type=email"));
  await p.waitForURL(/\/app/);
  return p;
}

// ---- sign-up, no factory yet, forgotten password
const person = `person-${run}@example.test`, outsiderEmail = `outsider-${run}@example.test`;
let [p, outsider, admin, energy] = await Promise.all([signUp(person, "First-password-1"), signUp(outsiderEmail, "First-password-1"),
  signedIn("admin@demo.greenthread.test"), signedIn("energy@demo.greenthread.test")]);
await p.getByText("No order is shared with you yet").waitFor();
ok("a new account has no factory and is told what to do", /No order is shared with you yet[^]*ask its admin to invite you/.test(await main(p)), await main(p));

await p.context().close();
p = await newPage();
await p.goto(`${WEB}/forgot-password`);
await p.fill("input[type=email]", person);
await p.click("button[type=submit]");
await p.waitForURL(/check-email/);
await p.goto(await mailLink(person, "recovery"));
await p.locator("input[type=password]").nth(0).fill("Second-password-2");
await p.locator("input[type=password]").nth(1).fill("Second-password-2");
await p.click("button[type=submit]");
await p.waitForURL(/login\?reset=done/);
await submitLogin(p, person, "First-password-1");
await p.waitForSelector("main p[role=alert]");
ok("the old password stops working", /Incorrect email or password\./.test(await main(p)));
await submitLogin(p, person, "Second-password-2");
await p.waitForURL(/\/app/);
ok("the new password works", true);

// ---- each refusal gives its reason (the forms themselves: scripts/e2e_auth.mjs)
{
  const q = await newPage(), alert = () => q.locator("main p[role=alert]").first().innerText();
  await q.goto(`${WEB}/forgot-password`);
  await q.fill("input[type=email]", `nobody-${run}@example.test`);
  await q.click("button[type=submit]");
  ok("a reset for an email without an account says so", /No account uses this email/.test(await alert()));
  await q.goto(`${WEB}/auth/callback?code=opened-in-another-browser`);
  ok("a confirmation link opened in another browser: confirmed, sign in", /login\?confirmed=1/.test(q.url()) && /Your email is confirmed/.test(await main(q)), q.url());
  await q.goto(`${WEB}/auth/callback?error=access_denied&error_code=otp_expired`);
  ok("a used confirmation link says so", /invalid or has expired[^]*Just sign in/.test(await alert()));
  await q.goto(`${WEB}/auth/callback?next=%2Freset-password&code=opened-in-another-browser`);
  ok("a reset link opened in another browser says so", /different browser/.test(await alert()));
  await q.route("**/auth/v1/token**", (x) => x.abort());
  await submitLogin(q, person, "Second-password-2");
  ok("no connection says so", /We couldn't reach the server/.test(await alert()));
  await q.context().close();
}

// ---- a server fault says what kind it is, in both languages
{
  const path = `**/api/v1/factories/${FACTORY}/members`, q = await newPage();
  await submitLogin(q, "admin@demo.greenthread.test", DEMO_PASSWORD);
  await q.waitForURL(/\/app/);
  const seen = async (respond) => {
    await q.unroute(path);
    await q.route(path, respond);
    await q.goto(`${WEB}/app/f/${FACTORY}/settings`);
    return q.locator("main [role=alert]").first().innerText();
  };
  const fault = (code, reference) => (x) => x.fulfill({ status: 500, json: { error: { code, message: "m", details: { reference } } } });
  const texts = [await seen(fault("database_unavailable", "ab12cd34")), await seen((x) => x.fulfill({ status: 502, body: "<html>" })), await seen((x) => x.abort())];
  ok("server faults give their reason", /database could not be reached[^]*reference: ab12cd34/.test(texts[0]) && /not answering properly \(error 502\)/.test(texts[1])
    && /Check your internet connection/.test(texts[2]), texts);
  await q.context().addCookies([{ name: "gt_lang", value: "bn", url: WEB }]);
  const bangla = await seen(fault("database_unavailable", "ab12cd34"));
  ok("and in Bangla", /ডেটাবেসের সঙ্গে সংযোগ করা যায়নি[^]*ab12cd34/.test(bangla), bangla);
  await q.context().close();
}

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
await p.getByRole("tab", { name: "Tariff" }).waitFor();
const kbLink = (q) => q.locator(`a[href="/app/f/${FACTORY}/knowledge"]`).count();
ok("only the admin sees Members and the knowledge base", await p.getByRole("tab", { name: "Members" }).count() === 0 && await kbLink(p) === 0
  && await admin.getByRole("tab", { name: "Members" }).count() === 1 && await kbLink(admin) > 0);
await p.goto(`${WEB}/app/f/${FACTORY}/knowledge`);
await p.getByText("The knowledge base is for factory admins.").waitFor();
ok("the knowledge base address says who it is for", await p.getByRole("table").count() === 0);
await admin.getByRole("button", { name: `Remove: ${person}` }).click();
await admin.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
await row(person).waitFor({ state: "detached" });
await p.goto(`${WEB}/app/f/${FACTORY}`);
ok("a removed member loses access at once", !(await p.locator("body").innerText()).includes("Demo Knit Composite Ltd"));

// ---- everyone is a buyer: a factory admin shares an order with an email
const shopper = `buyer-${run}@example.test`, b = await signUp(shopper, "First-password-1");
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
const mine = b.getByRole("region", { name: "Shared with you" });
await mine.getByRole("link", { name: "Open the passport" }).waitFor();
ok("the buyer sees the order", (await mine.innerText()).includes(order.po_number));
const [pdf, others] = await Promise.all([b.request.get(`${WEB}/api/v1/orders/${order.id}/report.pdf`), call(outsider, "/buyer/orders")]);
ok("and its report; nobody else does", pdf.status() === 200 && others.data.length === 0, [pdf.status(), others]);
ok("a buyer cannot see who else it is shared with", (await call(b, share)).status === 404);
await admin.getByRole("button", { name: `Stop sharing: ${shopper}` }).click();
await admin.getByRole("dialog").getByRole("button", { name: "Stop sharing", exact: true }).click();
await admin.getByRole("button", { name: `Stop sharing: ${shopper}` }).waitFor({ state: "detached" });
await b.goto(`${WEB}/app`);
await b.getByText("No order is shared with you yet").waitFor();
ok("until the factory stops sharing", (await call(b, share)).status === 404);

// ---- the product catalogue: a factory admin lists a product, every buyer sees it
const listing = `/orders/${order.id}/catalogue`, slug = details[shared.indexOf(order)].data.passport.public_slug;
const listed = async (who) => (await call(who, "/catalogue?limit=100")).data.find((x) => x.verify_url.endsWith(`/${slug}`));
const reportOf = (who) => who.request.get(`${WEB}/api/v1/catalogue/${slug}/report.pdf`).then((r) => r.status());
await call(admin, listing, "PUT", { listed: false });   // left over from an earlier run
ok("a published product is not listed by itself", !(await listed(b)) && await reportOf(b) === 404);
const refused = await Promise.all([call(energy, listing, "PUT", { listed: true }), call(b, listing, "PUT", { listed: true }), call(outsider, listing)]);
ok("only the factory admin lists it", refused[0].status >= 403 && refused[1].status === 404 && refused[2].status === 404, refused);
const unpublished = shared.find((_, i) => details[i].data?.passport?.status !== "published");
if (unpublished) ok("not before its passport is published", (await call(admin, `/orders/${unpublished.id}/catalogue`, "PUT", { listed: true })).status === 409);
await admin.goto(`${WEB}/app/f/${FACTORY}/orders/${order.id}`);
await admin.getByRole("button", { name: "Add to catalogue" }).click();
const ask = admin.getByRole("dialog");
ok("the admin is told what the passport page shows", /PO number and the quantity/.test(await ask.innerText()));
await ask.getByRole("button", { name: "Add to catalogue" }).click();
await admin.getByText(/^\W*In the catalogue$/).waitFor();
await b.goto(`${WEB}/app`);
await b.getByRole("region", { name: "Products" }).getByRole("link", { name: `Open the passport: ${order.product}` }).first().waitFor();
const item = await listed(outsider), shown = await b.getByRole("region", { name: "Products" }).innerText();
ok("every buyer sees the product, verified, with its footprint", !!item?.verified && item.kg_co2e_per_piece > 0 && shown.includes("Verified passport") && shown.includes(order.product), item);
ok("but no PO number, quantity or order", !JSON.stringify(item).includes(order.po_number) && !shown.includes(order.po_number) && !("pieces" in item) && (await call(b, "/buyer/orders")).data.length === 0, item);
ok("with its report; the order's own stays closed", await reportOf(b) === 200 && (await b.request.get(`${WEB}/api/v1/orders/${order.id}/report.pdf`)).status() === 404);
const visitor = await browser.newContext();
ok("a visitor who is not signed in sees no catalogue", (await visitor.request.get(`${WEB}/api/v1/catalogue`)).status() === 401);
await visitor.close();
await admin.getByRole("button", { name: "Take off" }).click();
await admin.getByRole("dialog").getByRole("button", { name: "Take off" }).click();
await admin.getByText(/^\W*Not in the catalogue$/).waitFor();
ok("taking it off works at once", !(await listed(b)) && await reportOf(b) === 404);

// ---- sign-in security
/** The code an authenticator app shows for `secret` (RFC 6238). */
function totp(secret, at = Date.now()) {
  const bits = [...secret.replace(/=+$/, "")].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  const time = Buffer.alloc(8);
  time.writeBigUInt64BE(BigInt(Math.floor(at / 30000)));
  const h = createHmac("sha1", Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2)))).update(time).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, "0");
}
const alertText = (q) => q.locator("main p[role=alert]").first().innerText();
await b.goto(`${WEB}/app/settings`);
await b.getByRole("button", { name: "Set up" }).click();
const setup = b.getByRole("dialog");
const secret = await setup.locator(".font-ledger").innerText();
ok("the QR code loads", await setup.locator("img").evaluate((i) => i.naturalWidth > 0));
await setup.locator("input").fill(totp(secret, Date.now() - 600_000));
await setup.getByRole("button", { name: "Turn on" }).click();
await setup.getByText(/not right or has expired/).waitFor();
await setup.locator("input").fill(totp(secret));
await setup.getByRole("button", { name: "Turn on" }).click();
await b.getByRole("button", { name: "Turn off" }).waitFor();
await b.getByText("Two-step sign-in turned on").waitFor();
ok("two-step sign-in is set up and recorded", true);

const second = await newPage();
await submitLogin(second, shopper, "First-password-1");
await second.waitForURL(/two-step/);
await second.goto(`${WEB}/app/settings`);
ok("the password alone leads to the code page", second.url() === `${WEB}/two-step?next=%2Fapp%2Fsettings`, second.url());
const early = await Promise.all([call(second, "/buyer/orders"), call(second, "/profile", "PUT", { preferred_language: "en" })]);
ok("and opens no data", early.every((r) => r.status === 403 && r.code === "mfa_required"), early);
await second.fill("main input", "000000");
await second.click("button[type=submit]");
ok("a wrong code is refused", /not right or has expired/.test(await alertText(second)));
await second.fill("main input", totp(secret));
await second.click("button[type=submit]");
await second.waitForURL(`${WEB}/app/settings`);
ok("the code opens the page asked for", (await call(second, "/buyer/orders")).status === 200);

const reset = await newPage();
await reset.goto(`${WEB}/forgot-password`);
await reset.fill("input[type=email]", shopper);
await reset.click("button[type=submit]");
await reset.waitForURL(/check-email/);
await reset.goto(await mailLink(shopper, "recovery"));
await reset.waitForURL(/two-step\?next=%2Freset-password/);
ok("an emailed reset link still asks for the code", true);

await second.getByLabel("Current password").fill("not-the-password");
await second.getByLabel("New password", { exact: true }).fill("Third-password-3");
await second.locator("input[autocomplete=new-password]").nth(1).fill("Third-password-3");
await second.getByRole("button", { name: "Change password" }).click();
await second.getByText("The current password is not right.").waitFor();
await second.getByLabel("Current password").fill("First-password-1");
await second.getByRole("button", { name: "Change password" }).click();
await second.getByText("Password changed. Your other devices are signed out.").waitFor();
await b.goto(`${WEB}/app/settings`);
ok("changing the password needs the old one and signs other devices out", /\/login/.test(b.url()) && (await call(second, "/buyer/orders")).status === 200, b.url());

await p.goto(`${WEB}/app/settings`);
const third = await signedIn(person, "Second-password-2");
await third.goto(`${WEB}/app/settings`);
await third.getByRole("button", { name: "Sign out of all devices" }).click();
await third.getByRole("dialog").getByRole("button", { name: "Sign out of all devices" }).click();
await third.waitForURL(/\/login/);
await p.goto(`${WEB}/app`);
ok("sign out of all devices ends the other session too", /\/login/.test(p.url()), p.url());

const signInAs = async (email, password) => { await submitLogin(third, email, password); return alertText(third); };
const answers = { [outsiderEmail]: [], [`nobody-${run}@example.test`]: [] };
for (const email of Object.keys(answers)) for (let i = 0; i < 10; i++) answers[email].push(await signInAs(email, "wrong-password"));
const [known, unknown] = Object.values(answers);
ok("a wrong password and an unknown email get the same answer, nine times", [...known.slice(0, 9), ...unknown.slice(0, 9)].every((x) => /Incorrect email or password\.$/.test(x)), answers);
ok("the tenth must wait", [known, unknown].every((x) => /Too many attempts/.test(x[9])), answers);
ok("then even the right password must wait", /Too many attempts/.test(await signInAs(outsiderEmail, "First-password-1")));

const write = (origin) => fetch(`${WEB}/api/v1/factories/${FACTORY}/members`, { method: "POST", body: "{}",
  headers: { authorization: `Bearer ${jwt}`, "content-type": "application/json", ...(origin ? { origin } : {}) } }).then(async (r) => (await r.json()).error.code);
const origins = await Promise.all([write("https://evil.example"), write("null"), write(WEB), write()]);
ok("a write sent from another site is refused", origins[0] === "bad_origin" && origins[1] === "bad_origin" && origins[2] !== "bad_origin" && origins[3] !== "bad_origin", origins);
const upload = (path, body, name, type) => { const f = new FormData(); f.set("file", new Blob([body], { type }), name); f.set("mapping", "{}"); f.set("title", "A document"); f.set("doc_type", "internal"); f.set("language", "en");
  return fetch(`${WEB}/api/v1/factories/${FACTORY}/${path}`, { method: "POST", headers: { authorization: `Bearer ${jwt}` }, body: f }).then((r) => r.status); };
const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0]);
const fakes = await Promise.all([upload("bills", exe, "bill.pdf", "application/pdf"), upload("uploads/preview", exe, "a.csv", "text/csv"), upload("uploads/csv", exe, "a.csv", "text/csv"),
  upload("uploads/production", exe, "a.xlsx", "text/csv"), upload("kb/documents", exe, "a.pdf", "application/pdf")]);
ok("a program renamed to a bill, sheet or document is refused", fakes.every((s) => s === 415), fakes);

const page = await fetch(`${WEB}/login`), policy = page.headers.get("content-security-policy") ?? "";
ok("security headers are sent", /'nonce-[^']+' 'strict-dynamic'/.test(policy) && !/script-src[^;]*unsafe/.test(policy) && /max-age/.test(page.headers.get("strict-transport-security") ?? "") && /camera=\(\)/.test(page.headers.get("permissions-policy") ?? ""), policy);
ok("the page policy blocked nothing of ours", cspErrors.length === 0, cspErrors);
await outsider.goto(`${WEB}/app`);
ok("and stops an injected script", await outsider.evaluate(() => { document.body.insertAdjacentHTML("beforeend", '<img src=x onerror="window.hacked=1">'); return new Promise((r) => setTimeout(() => r(window.hacked === undefined), 500)); }));

// ---- the compliance officer finds an order in the list, reads it, and creates none
const officer = await signedIn("compliance@demo.greenthread.test");
await officer.goto(`${WEB}/app/f/${FACTORY}/orders`);
await officer.getByRole("link", { name: new RegExp(order.po_number) }).first().click();
await officer.waitForURL(new RegExp(`/orders/${order.id}`));
await officer.getByText("Review and approval").waitFor();
ok("the compliance officer opens an order from the list", (await main(officer)).toUpperCase().includes(order.po_number.toUpperCase()));
const orderList = `/factories/${FACTORY}/orders`;
ok("but creates none, and the energy manager still sees none", (await call(officer, orderList, "POST", { po_number: `PO-NO-${run}`, product: "x", pieces: 1 })).status === 403 && (await call(energy, orderList)).status === 403);

// ---- the GreenThread team creates a factory and picks its admins
const teamPath = "/admin/factories", closed = await Promise.all([admin, officer, outsider].flatMap((q) => [call(q, teamPath), call(q, teamPath, "POST", { name: "Mine", admin_email: person })]));
ok("factories are closed to everyone else", closed.every((r) => r.status === 404), closed);
await admin.goto(`${WEB}/app/admin/factories`);
ok("a factory admin finds no such page", !(await admin.locator("body").innerText()).includes("New factory"));
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!SERVICE) console.log("skip  the Factories screen: set SUPABASE_SERVICE_ROLE_KEY");
else {
  const teamEmail = `team-${run}@example.test`, team = await signUp(teamEmail, "First-password-1"), mill = `Mill ${run}`;
  const session = await (await fetch(`${SB}/auth/v1/token?grant_type=password`, { method: "POST", headers: { apikey: KEY, "content-type": "application/json" },
    body: JSON.stringify({ email: teamEmail, password: "First-password-1" }) })).json();
  const made = await fetch(`${SB}/rest/v1/platform_admins`, { method: "POST", headers: { apikey: SERVICE, authorization: `Bearer ${SERVICE}`, "content-type": "application/json" }, body: JSON.stringify({ user_id: session.user.id }) });
  if (!made.ok) throw new Error(`no team admin: ${made.status} ${await made.text()}`);
  ok("without the two-step code the team admin is refused too", (await call(team, teamPath)).status === 404);
  await team.goto(`${WEB}/app/admin/factories`);
  await team.waitForURL(/settings\?need=code/);
  await team.getByRole("button", { name: "Set up" }).click();
  const box = team.getByRole("dialog"), key = await box.locator(".font-ledger").innerText();
  await box.locator("input").fill(totp(key));
  await box.getByRole("button", { name: "Turn on" }).click();
  await team.getByRole("button", { name: "Turn off" }).waitFor();
  await team.goto(`${WEB}/app`);
  await team.getByRole("button", { name: /Account/ }).click();
  await team.getByRole("link", { name: "Factories" }).click();
  await team.waitForURL(/admin\/factories/);
  const create = async (email) => { await team.getByLabel("Factory name").fill(mill); await team.getByLabel("City").fill("Savar"); await team.getByLabel("Email of its first admin").fill(email); await team.getByRole("button", { name: "Create factory" }).click(); };
  await create(`nobody-${run}@example.test`);
  await team.getByText("No account with a confirmed email for this address.").first().waitFor();
  await create(teamEmail);
  await team.getByText("You cannot make yourself a factory admin.").first().waitFor();
  ok("an unknown email and yourself are refused, with the reason", !(await call(team, teamPath)).data.some((f) => f.name === mill));
  await create(outsiderEmail);
  const line = team.getByRole("row").filter({ hasText: mill });
  await line.getByText(outsiderEmail).waitFor();
  ok("the new factory is in the list; its only admin cannot be removed", await line.getByRole("button", { name: /^Remove/ }).count() === 0);
  const made1 = (await call(team, teamPath)).data.find((f) => f.name === mill), admins = `${teamPath}/${made1.id}/admins`;
  const last = await call(team, `${admins}/${made1.admins[0].user_id}`, "DELETE");
  ok("nor through the API", last.status === 422 && last.code === "last_admin", last);
  ok("the team admin does not get into the factory", (await call(team, `/factories/${made1.id}/members`)).status === 404);
  await outsider.goto(`${WEB}/app/f/${made1.id}/settings`);
  await outsider.getByRole("tab", { name: "Members" }).click();
  await outsider.getByRole("button", { name: "Invite", exact: true }).waitFor();
  ok("its admin opens it and can invite people", (await outsider.locator("body").innerText()).includes(mill));
  await line.getByRole("button", { name: /^Add admin/ }).click();
  const add = team.getByRole("dialog");
  await add.getByLabel("Email").fill(person);
  await add.getByRole("button", { name: "Add admin" }).click();
  await line.getByText(person).waitFor();
  const again = await call(team, admins, "POST", { email: person });
  ok("a second admin is added, once", again.status === 422 && again.code === "already_admin", again);
  await line.getByRole("button", { name: new RegExp(`^Remove: ${outsiderEmail}`) }).click();
  await team.getByRole("dialog").getByRole("button", { name: "Remove", exact: true }).click();
  await line.getByText(outsiderEmail).waitFor({ state: "detached" });
  ok("the first one is removed and out at once", (await call(outsider, `/factories/${made1.id}/members`)).status === 404);
  await team.goto(`${WEB}/app/admin/security`);
  const records = team.getByRole("table");
  await records.getByText(`by ${teamEmail}`).first().waitFor();
  ok("each change is recorded with who made it", await records.getByRole("row").filter({ hasText: `by ${teamEmail}` }).count() >= 3);
}

await browser.close();
console.log(failed ? `\n${failed} FAILED` : "\nAll passed");
process.exit(failed ? 1 : 0);
