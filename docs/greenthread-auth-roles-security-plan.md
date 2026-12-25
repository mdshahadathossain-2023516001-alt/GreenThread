# GreenThread Auth, Roles and Security Plan

Dec 24, 2026 · @Riyad

This single plan replaces the separate authentication plan and roles and security plan: it brings ProjectBridge-style sign-in to GreenThread, lets admins assign roles, keeps admin rights under strict Supabase control, and fixes the security issues found in the code.

> **Changed on Dec 24, 2026:** every account is a buyer, and a factory shares an order with a buyer’s email. The parts below about `buyer_admin`, buyer organisations, their verification, buyer invites and their screens no longer apply. Every signed-in buyer also sees the product catalogue: only products a factory admin chose to list, each with a published passport.

## Context

**Reminder for Claude Code:** the backend plans, the frontend plan and the Gemini switch are already built in this repo. No earlier auth or roles plan has been run; this single plan covers both. Keep Supabase Auth as the only identity system, because every row-level security policy uses `auth.uid()`, and change the database only through new migrations.

### GreenThread today

| Part | Current state |
| --- | --- |
| Sign-in | Email and password only, through Supabase Auth (`signInWithPassword` in `app/login/page.tsx`) |
| Session | Supabase cookies refreshed by `proxy.ts`; signed-out visitors to `/app` go to `/login?next=...` |
| Sign-up | Allowed in `supabase/config.toml`, but no sign-up page; email confirmation off |
| Factory roles | `factory_admin`, `energy_manager`, `merchandiser`, `auditor`, `compliance_officer` (`compliance_officer` can also be an extra role) |
| Becoming an admin | **Any signed-in user** can call `create_factory` and becomes that factory’s `factory_admin`; a factory admin can also invite more factory admins |
| Assigning roles | Only `POST /api/v1/factories/{id}/members` (invite by email); no screen to list, change or remove members |
| Buyers | Not a factory role: a buyer creates their own buyer organisation and sees only orders shared with it |
| Missing | Sign-up page, Google sign-in, forgot and reset password, account status, sign-in limits, auth events, platform admin |

### Security already done well

- Row-level security on all 50 tables; all 43 security-definer functions pin `search_path`.
- `CORE_API_KEY` checked with a constant-time comparison in the Python service.
- Upload limits: bills 20 MB (PDF, PNG, JPEG, WebP), CSV 50 MB.
- 60 writes a minute per user, counted in Postgres.
- A factory can never lose its last `factory_admin`; auditors need an end date.
- The MCP server runs every tool with the user’s own token.
- Basic security headers (`nosniff`, `X-Frame-Options: DENY`, referrer policy).

### Deadline

The Congress Day final is on 26 December 2026. Phase A at the end is small enough to finish before it; the rest follows.

## ProjectBridge’s sign-in rules

ProjectBridge runs its own sign-in on an Express server with strict safety rules; GreenThread copies the rules, not the code, on top of Supabase Auth. This comes from the local copy at `C:\Users\Riyad\Project_Bridge` (server `src/modules/accounts`, `src/middleware`), because the private GitHub repo was not reachable from here.

| ProjectBridge feature | How it works there | GreenThread equivalent |
| --- | --- | --- |
| Email and password | bcrypt (12 rounds), password 8–128 characters | Supabase Auth (already bcrypt); same length rule |
| Google sign-in | Google ID token checked; linked by Google ID, else by verified email, else a new account | Supabase Google provider, same linking rules |
| Session | Random token in an `httpOnly`, `SameSite=Lax` cookie, only its SHA-256 stored, 7-day expiry | Supabase session cookies through `@supabase/ssr` and `proxy.ts` |
| Account status | ACTIVE, RESTRICTED, SUSPENDED, BANNED, checked on every request | `profiles.status`, checked in `proxy.ts` and `is_member()` |
| Role on sign-up | Always the lowest role; any `role` sent by the client is stripped | No role on sign-up at all |
| Admin role | `ADMIN` is never assignable through sign-up | Admins granted only in Supabase (see Roles) |
| Forgot password | Same reply for any email; single-use link, 1-hour expiry | `resetPasswordForEmail`, same neutral reply |
| Reset password | Signs out every device | `updateUser`, then `signOut({ scope: 'global' })` |
| Sign-in errors | One message for wrong email or password; equal timing | “Incorrect email or password.” |
| Rate limits | Failed sign-ins per IP and email, 15 minutes; separate email limit | Supabase Auth rate limits plus a limiter on GreenThread’s auth routes |
| Cross-site protection | `checkOrigin` refuses writes from other origins; HTTPS redirect | Same on `/api/v1` write routes |
| Audit | LOGIN\_SUCCEEDED, LOGIN\_FAILED, LOGIN\_BLOCKED, GOOGLE\_LINKED, PASSWORD\_RESET, USER\_REGISTERED | Same events in `auth_events` |

## Accounts and sign-in

Anyone can create an account, but a new account has no role and sees nothing until a factory admin or buyer admin invites it.

### Methods

| Method | Rules |
| --- | --- |
| Email and password | Name (2–80 characters), email, password (8–128 characters). Email confirmation on in the hosted project, off locally |
| Google | Supabase Google provider; verified Google emails only; button shown only when the provider is configured |
| Invite link | Invitee signs up or signs in with the invited email; the invite is claimed only once that email is confirmed |

### Account linking

Google sign-in with an email that already has an account links to it only if that email is verified. If the existing account’s email was never confirmed, remove its password, sign out its sessions and cancel its reset links before linking, as ProjectBridge’s `linkGoogle` does.

### Account status

| Status | Effect |
| --- | --- |
| active | Normal use |
| restricted | Can sign in and read; every write returns 403 “Your account is restricted” |
| suspended | Cannot sign in; all sessions signed out |
| banned | Same as suspended, different message |

Status lives in `profiles.status`, is checked on every page load in `proxy.ts`, and `is_member()` returns false for suspended or banned users, so row-level security blocks them too. Only a platform admin can change it.

### Sessions

- Access tokens last 1 hour (`jwt_expiry = 3600`) and refresh automatically, with refresh token rotation on.
- Sign-in lasts at most 7 days without activity.
- “Sign out of all devices” in Settings → Security; a password reset or suspension does the same.

### Auth events

A new `auth_events` table (user, event, IP truncated to /24, user agent, time) records `USER_REGISTERED`, `USER_REGISTERED_GOOGLE`, `LOGIN_SUCCEEDED`, `LOGIN_FAILED`, `LOGIN_BLOCKED`, `GOOGLE_LINKED`, `PASSWORD_RESET_REQUESTED`, `PASSWORD_RESET`, `INVITE_CLAIMED`, `STATUS_CHANGED`, `SIGNED_OUT_ALL`. Users see their own; platform admins see all. Never store a password, token or reset link.

### Screens

| Route | Purpose |
| --- | --- |
| `/login` | Email and password, “Continue with Google”, links to sign-up and forgot password |
| `/signup` | Name, email, password, Google; email prefilled from an invite link |
| `/check-email` | “We sent a link to your email”, with a rate-limited resend |
| `/forgot-password` | Email only; always the same neutral reply |
| `/reset-password` | New password twice, from the email link |
| `/auth/callback` | Finishes Google sign-in and email links, claims invites, redirects to `next` |
| `/account-blocked` | Explains a suspended or banned account |
| `/app/settings` → Security | Change password, linked sign-in methods, sign out of all devices |

### Messages (Bangla and English)

| Case | Message |
| --- | --- |
| Wrong email or password | “Incorrect email or password.” |
| Email already registered | “An account with this email already exists. Try signing in or resetting your password.” |
| Forgot password | “If an account exists for that email, a reset link is on its way.” |
| Too many attempts | “Too many attempts. Please wait 15 minutes and try again.” |
| Expired or used link | “This link is invalid or has expired. Please request a new one.” |
| Signed in, no role yet | “You don’t have access to a factory yet. Ask your factory admin to invite you.” |

## Roles and strict admin control

No admin role can be gained through the app: `platform_admin`, `factory_admin` and `buyer_admin` are granted only inside Supabase, by someone with database access, and the database itself refuses every other attempt.

### Roles

| Role | Area | Can do | Granted by |
| --- | --- | --- | --- |
| `platform_admin` | Whole platform | Account status, buyer verification, auth events | **Supabase only** (SQL Editor) |
| `factory_admin` | One factory | Settings, tariff, members and non-admin roles; signs approved passports | **Supabase only** (SQL Editor) |
| `buyer_admin` | One buyer organisation | Manage the organisation’s buyers | **Supabase only** (SQL Editor) |
| `energy_manager` | One factory | Bills, uploads, meters, schedules, recommendations | Factory admin, in the app |
| `merchandiser` | One factory | Orders, allocations, passport drafts, sharing with buyers | Factory admin, in the app |
| `compliance_officer` | One factory, main or extra role | Approve or reject passports in review | Factory admin, in the app |
| `auditor` | One factory, read-only, with an end date | Read everything, change nothing | Factory admin, in the app |
| `buyer` | One buyer organisation | Read passports shared with the organisation | Buyer admin or a factory’s buyer invite, in the app |

### What changes in the database

1. **No self-made factories:** revoke `create_factory` from `authenticated`. A new `admin_create_factory(name, country, city, mib_id, timezone, admin_email)` creates a factory and its first admin, and is executable only by `postgres` and `service_role`.
2. **Admin grant functions,** executable only by `postgres` and `service_role`: `grant_factory_admin(factory, email)`, `revoke_factory_admin(factory, email)`, `grant_buyer_admin(buyer_org, email)`, `create_buyer_org_admin(name, country, email_domain, admin_email)`.
3. **A guard trigger on `factory_members` and `buyer_org_members`:** any insert or update that sets an admin role (as main role or in `extra_roles`) raises an error unless the request comes from `postgres` or `service_role`. Check `auth.role()`: it is `authenticated` or `anon` for every app request, so the app can never pass.
4. **`invite_member` and every role RPC reject admin roles,** with the message “Admin roles are managed by the GreenThread team.”
5. **`platform_admins` table** with no grants at all to `authenticated` or `anon`; rows are added only in the SQL Editor. `is_platform_admin()` reads it for policies.
6. **Buyer organisations** are created only by a platform admin (`create_buyer_org_admin`); revoke `create_buyer_org` from `authenticated`. This also stops fake brand organisations.
7. **Every admin grant and revoke is logged** by trigger in `audit_log`, including the database user who ran it.
8. **The last-admin guard stays:** a factory always keeps at least one `factory_admin`.
9. **Later, multi-factor sign-in for admins:** admin RPCs require `auth.jwt() ->> 'aal' = 'aal2'` once TOTP is set up.

### How you grant admin rights (SQL Editor)

```sql
-- a new factory with its first admin (the person must already have an account)
select public.admin_create_factory('Demo Knit Ltd', 'BD', 'Gazipur', null, 'Asia/Dhaka', 'owner@example.com');

-- another admin for an existing factory
select public.grant_factory_admin('FACTORY-ID', 'person@example.com');

-- make yourself platform admin
insert into public.platform_admins (user_id)
select id from auth.users where email = 'you@example.com';
```

### In the app

- Remove any “Create factory” button; a user with no factory sees “You don’t have access to a factory yet. Ask your factory admin to invite you, or contact the GreenThread team to register your factory.”
- The Members screen never offers `factory_admin` in the role list.

### Other role rules

- Nobody can change their own role.
- **Separation of duties:** the person who drafted a passport cannot approve it, even holding `compliance_officer`.
- Auditors always have an end date.

## Member and buyer management

Factory admins manage their factory’s non-admin members from a Members screen, and invite buyers from a Buyers screen; every change goes through an audited database function.

### Screens

| Screen | Who | What it shows and does |
| --- | --- | --- |
| Settings → Members | factory\_admin (others read-only) | Name, email, main role, extra roles, end date for auditors, joined, last sign-in. Change role, add or remove `compliance_officer`, set an auditor’s end date, remove. Admins are shown with a lock: “Managed by the GreenThread team” |
| Settings → Members → Invite | factory\_admin | Email, role (no admin option), extra roles, end date for auditors. Pending invites with expiry, resend and revoke |
| Settings → Buyers | factory\_admin, merchandiser | Buyer organisations this factory shares with, marked verified. “Invite a buyer”: email plus an existing verified buyer organisation; the email’s domain must match the organisation’s |
| Buyer → Organisation | buyer\_admin | The organisation’s buyers; invite or remove buyers (not admins) |
| Admin → Users | platform\_admin | Search users, set status with a reason, see auth events |
| Admin → Buyer organisations | platform\_admin | List, verify or reject; creation itself is done in the SQL Editor |

Every role change and removal asks for confirmation in a dialog naming the person and the new role.

### Database changes (new migrations only)

- **Audited RPCs:** `list_members(factory)` (emails through a security-definer join, so the browser never reads `auth.users`), `change_member_role`, `set_extra_roles`, `remove_member`, `revoke_invite`, `resend_invite`, `invite_buyer`, `list_buyer_members`, `remove_buyer`, `set_user_status`. Each checks the caller’s role first, refuses admin roles, and writes `audit_log`.
- **Revoke direct writes:** remove `insert, update, delete` on `factory_members`, `factory_invites` and `buyer_org_members` from `authenticated`; keep `select`.
- **Invites:** `expires_at` (7 days) and `revoked_at` on `factory_invites`; a `buyer_invites` table with the same columns plus `buyer_org_id`; invites always return the same response whether or not the email has an account; claimed only for confirmed emails.
- **Buyer organisations:** `verified_at`, `verified_by`, `email_domain` on `buyer_orgs`; `role` (`buyer_admin` or `buyer`) on `buyer_org_members`.
- **Separation of duties:** passport approval refuses when `auth.uid()` is the passport’s `created_by`.
- **Account status:** `status`, `status_reason`, `status_changed_by`, `status_changed_at` on `profiles`.

### API routes

| Method and path | Role |
| --- | --- |
| `GET /api/v1/factories/{id}/members` | Any member |
| `PATCH /api/v1/factories/{id}/members/{userId}` | factory\_admin (non-admin roles only) |
| `DELETE /api/v1/factories/{id}/members/{userId}` | factory\_admin |
| `GET`, `DELETE /api/v1/factories/{id}/invites/{inviteId}`, `POST .../resend` | factory\_admin |
| `POST /api/v1/factories/{id}/buyer-invites` | factory\_admin, merchandiser |
| `GET`, `POST`, `DELETE /api/v1/buyer-orgs/{id}/members` | buyer\_admin |
| `POST /api/v1/admin/users/{id}/status` | platform\_admin |
| `POST /api/v1/admin/buyer-orgs/{id}/verify` | platform\_admin |

Remove `POST /api/v1/factories` and `POST /api/v1/buyer-orgs`, or make them return 403 “Managed by the GreenThread team”.

## Security review

A review of the code on 24 December 2026 found three high-risk issues, all about who can gain power: anyone can make themselves a factory admin, an invite can be taken with an unconfirmed email, and one person can approve their own passport.

| # | Risk | Issue | Where | Fix |
| --- | --- | --- | --- | --- |
| 1 | High | **Anyone can become an admin.** Any signed-in user can call `create_factory` and becomes `factory_admin`; a factory admin can also invite other factory admins | `create_factory` and `invite_member` (security migration); `POST /api/v1/factories` | Admin roles only in Supabase: service-role-only functions, guard trigger, RPCs refuse admin roles (see Roles) |
| 2 | High | **Invite takeover.** `claim_invites` runs when an account is created and confirmation is off, so whoever signs up with an invited email gets that role without owning the email | `claim_invites` trigger on `auth.users`; `enable_confirmations = false` | Claim only when `email_confirmed_at` is set; confirmation on in the hosted project |
| 3 | High | **Self-approval.** A merchandiser who also holds `compliance_officer` can draft and approve their own passport | Passport approval function (compliance migration) | Refuse when the approver is the passport’s `created_by` |
| 4 | Medium | **Account discovery and no consent.** `invite_member` answers `added` for existing users and `invited` for others, and adds existing users without asking | `invite_member` | Always a pending invite with the same answer; the invitee accepts in the app |
| 5 | Medium | **Fake buyer organisations.** Anyone can create a buyer organisation with a real brand’s name | `create_buyer_org` | Only platform admins create them, in Supabase; verified flag; buyer invites must match the email domain |
| 6 | Medium | **Unaudited role changes.** Factory admins can write `factory_members` and `factory_invites` directly through the Supabase API | Grants in the security migration | Audited RPCs only; revoke direct writes |
| 7 | Medium | **Invites never expire** and cannot be revoked | `factory_invites` | `expires_at` 7 days, `revoked_at`, revoke and resend |
| 8 | Medium | **Exposed secrets.** The local `CORE_API_KEY` and passport signing key appeared in screenshots on 17 December, and the `CORE_API_KEY` was briefly stored in the hosted `app_settings` | This chat; hosted database | New `CORE_API_KEY` and signing key for the hosted project; hosted `app_settings` empty until the service is deployed |
| 9 | Low | **No account status, sign-in limits or auth events** | Auth | Accounts and sign-in section |
| 10 | Low | **No Content-Security-Policy or HSTS headers** | `next.config.ts` | CSP (self, Supabase URL, Google sign-in) and `Strict-Transport-Security` in production |
| 11 | Low | **No origin check** on `/api/v1` writes; `SameSite=Lax` cookies cover most cases | `lib/route.ts` | Refuse writes whose `Origin` is not the app’s, like ProjectBridge’s `checkOrigin` |

## Security rules and hardening checklist

These rules apply to every part of GreenThread, and Claude Code checks each one before calling a phase finished.

### Database

- Row-level security stays on for every table; every new table gets policies in the same migration.
- Security-definer functions set `search_path = public, pg_temp`, check `auth.uid()` first, and are granted only to the roles that need them.
- Admin functions (`admin_create_factory`, `grant_factory_admin`, `revoke_factory_admin`, `grant_buyer_admin`, `create_buyer_org_admin`) are revoked from `public`, `anon` and `authenticated`.
- `audit_log` is insert-only: no update or delete for anyone except `postgres`.
- Run `npx supabase db lint` and the Supabase security advisor; fix every warning.

### Web API (`/api/v1`)

- Every route goes through `route()` with Zod validation, sign-in check, rate limit and `requireRole()`.
- Writes refuse a foreign `Origin` header.
- Error replies never include stack traces, SQL or other users’ data; non-members get 404.
- The service-role key is used only in server code, never in anything sent to the browser.

### Public passport page

- Shows only signed, approved passports by their public ID; no factory internals (bills, members, raw meter data).
- Signature checked on the page with the published public key; a revoked passport shows “Revoked”.

### Uploads

- Check type by the file’s first bytes, not the browser’s `file.type`; keep the 20 MB bill and 50 MB CSV limits.
- Storage buckets private; files reached by short-lived signed URLs; path includes the factory ID and is checked by storage policies.
- CSV cells starting with `=`, `+`, `-` or `@` are escaped on export.

### AI (Gemini)

- Text from bills and documents is data, never instructions: the prompt says so, and AI output is validated against a schema before use.
- AI never approves, signs or changes roles; a person approves.
- No real factory private data on the Gemini free tier; demo data only until a paid key with data terms is in place.
- Per-factory daily AI limits stay on.

### Python core service and MCP server

- `CORE_API_KEY` checked with `hmac.compare_digest` (already done); service reachable only from the web server, not the public internet.
- CORS off (no browser calls); request size limits on.
- MCP tools are read-only for factory data and take a factory ID that is checked against the caller’s membership.

### Secrets

- `.env` files never committed; `.env.example` holds only names.
- New `CORE_API_KEY` and signing key for the hosted project; never paste keys into chat, docs, screenshots or commits.
- Run `git log -p | findstr /i "service_role private_key CORE_API_KEY"` (or `gitleaks`) once to confirm nothing leaked into history.

### Dependencies and headers

- `npm audit --omit=dev` and `pip-audit` with no high findings.
- `next.config.ts`: Content-Security-Policy, `Strict-Transport-Security` (production), keep `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy`, add `Permissions-Policy`.

### Monitoring

- Platform admins see failed sign-ins, blocked sign-ins, admin grants and status changes on one Security screen.
- An alert row when one IP fails sign-in more than 20 times in 15 minutes.

## Build order, tests, manual steps and the prompt

Build Phase A before the 26 December final and leave the rest for after, so the demo never breaks the day before judging.

### Phases

| Phase | When | What |
| --- | --- | --- |
| **A** | Before 26 December | Findings 1, 2, 3 and 6. Strict admin lockdown (service-role-only admin functions, guard trigger, `platform_admins`, `create_factory` and `create_buyer_org` revoked, `POST /api/v1/factories` disabled). Members screen through audited RPCs, admin roles locked. Direct writes revoked. Separation of duties. Auth screens: `/signup`, `/check-email`, `/forgot-password`, `/reset-password`, `/auth/callback`. Seed script makes the demo factory and admin through `admin_create_factory`, so the demo still works |
| **B** | After the final | Findings 4, 5, 7. Google sign-in and linking, account status and `/account-blocked`, invite consent and expiry, buyer invites and verification, Buyers screen, Admin → Users and Buyer organisations |
| **C** | After B | Findings 8–11. `auth_events`, rate limits on auth routes, origin check, CSP and HSTS, Security screen, full hardening checklist, admin multi-factor sign-in |

### Tests (SQL tests in `supabase/tests`, plus Playwright where noted)

1. A signed-in user calling `create_factory`, `admin_create_factory` or `grant_factory_admin` gets “permission denied”.
2. A factory admin inviting someone as `factory_admin` gets “Admin roles are managed by the GreenThread team.”
3. A direct `insert` or `update` on `factory_members` setting `factory_admin` (through the Supabase API) fails, also through `extra_roles`.
4. `grant_factory_admin` in the SQL Editor works and writes `audit_log`.
5. Removing or demoting the last factory admin fails.
6. A user cannot change their own role.
7. An invite is not claimed before the email is confirmed; an expired or revoked invite is never claimed.
8. The drafter of a passport cannot approve it.
9. Non-members get 404, wrong roles 403, on every members route.
10. Playwright: sign-up → check email (Mailpit) → sign in → “no factory yet” message; forgot and reset password; factory admin changes a member’s role.
11. The full demo path still runs end to end after the seed script.

### Manual steps for you

1. **Grant yourself platform admin** (local Studio http://127.0.0.1:54323 → SQL Editor, and later in the hosted project): the `insert into public.platform_admins` line from the Roles section, with your email.
2. **Create factories and factory admins only in the SQL Editor** with `admin_create_factory` and `grant_factory_admin`.
3. **Hosted project:** Authentication → Sign In / Providers → Email → turn on “Confirm email”.
4. **Rotate hosted secrets:** a new `CORE_API_KEY` (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) and a new signing key (`node scripts\gen_signing_key.mjs gt-2027-01`). Put them only in hosted settings and `.env` files, never in chat.
5. **Check emails locally** in Mailpit at http://127.0.0.1:54324.
6. **Phase B only:** a Google OAuth client in Google Cloud Console with redirect URIs `http://127.0.0.1:54321/auth/v1/callback` and `https://YOUR-PROJECT.supabase.co/auth/v1/callback`; custom SMTP in the hosted project before real users.

### Before you give the prompt

Save this doc as `docs/greenthread-auth-roles-security-plan.md` in the project folder (export as Markdown, or ask me to put it there).

### The prompt for Claude Code

```text
Read docs/greenthread-auth-roles-security-plan.md. It is the single plan for auth, roles,
strict admin control and security in GreenThread, and it replaces any earlier auth or roles plan.

The most important rule: nobody can become platform_admin, factory_admin or buyer_admin through
the app. Those roles are granted only in Supabase (SQL Editor or service_role). The database itself
must refuse every other attempt, including direct writes through the Supabase API.

Start in plan mode. Before writing any code:
1. Confirm each finding in the Security review table with the file and line where it happens,
   or tell me if one is already fixed or wrong.
2. List every file you will add or change for Phase A.
3. Stop and wait for my approval.

Then build Phase A only:
- New migrations only; never edit old migration files.
- Admin functions executable only by postgres and service_role; guard trigger on factory_members
  and buyer_org_members; platform_admins table with no grants to authenticated or anon;
  revoke create_factory and create_buyer_org from authenticated; disable POST /api/v1/factories
  and POST /api/v1/buyer-orgs.
- Invites claimed only for confirmed emails, with expires_at (7 days) and revoked_at.
- Separation of duties on passport approval.
- Audited member RPCs; revoke direct insert/update/delete on factory_members, factory_invites
  and buyer_org_members.
- Members screen and the auth screens listed in Phase A, in English and Bangla with i18next,
  using the design from the frontend plan (brand tokens, Noto Sans Bengali).
- Update the seed script so the demo factory and its admin are created with admin_create_factory,
  and the demo path still runs end to end.
- Write the SQL tests and Playwright tests from the plan.

When done, run npm run build, npm run typecheck, the SQL tests and the Python tests, and fix
every failure. Take screenshots of the new screens at 375 px and 1280 px. Commit with a clear
message. Never print or commit a secret.

Then show me the results, the SQL I must run by hand, and ask before starting Phase B.
```

## Change on 25 December 2026: sign-up, sign-in and the emails

- Sign-in gives one answer, "Incorrect email or password.", and the database function that told the
  two apart is closed (`20261225000003_neutral_sign_in.sql`). `/forgot-password` still says when an
  email has no account: the product owner chose this, within the 10 and 50 tries limits.
- One password schema for the forms and the server, with a live checklist. Sign-up and the new
  password go through `/api/v1/auth/*`, which passes on a name and never a role.
- Emailed links open `/auth/confirm` and carry a token hash, so they work in any browser. A new
  password needs a session that came from a reset link.
- Set-up by hand: README, "Accounts and sign-in".
