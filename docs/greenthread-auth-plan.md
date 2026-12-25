# GreenThread Authentication Plan

Dec 24, 2026 · @Riyad

This plan brings ProjectBridge-style authentication to GreenThread, and is written for Claude Code to run on the existing repo.

## Context

**Reminder for Claude Code:** the backend plans, the frontend plan and the Gemini switch are already built in this repo. This plan only changes sign-up, sign-in and account handling. Keep Supabase Auth, because every row-level security policy uses `auth.uid()`.

### GreenThread today

| Part | Current state |
| --- | --- |
| Sign-in | Email and password only, through Supabase Auth (`signInWithPassword` in `app/login/page.tsx`) |
| Session | Supabase cookies refreshed by `proxy.ts`; signed-out visitors to `/app` go to `/login?next=...` |
| Sign-up | Allowed in `supabase/config.toml`, but there is no sign-up page; email confirmation is off |
| Team access | `factory_members` with roles; `invite_member` adds existing users or leaves an invite claimed at sign-up |
| Missing | Sign-up page, Google sign-in, forgot and reset password, account status (suspended or banned), sign-in rate limits, auth events in the audit log |

### What this plan adds

The account features and safety rules of ProjectBridge’s sign-in, rebuilt on Supabase Auth instead of ProjectBridge’s own session table, so nothing in GreenThread’s data security changes.

### Deadline

The Congress Day final is on 26 December 2026. Phase 1 (forgot password, sign-up through an invite, safe errors) is small enough to finish before it; Google sign-in and account status can follow afterwards if time is short.

## How ProjectBridge does authentication

ProjectBridge runs its own sign-in on an Express server, with sessions kept in its database and a strict set of safety rules. This summary comes from the local copy at `C:\Users\Riyad\Project_Bridge` (server `src/modules/accounts`, `src/middleware`), because the private GitHub repo was not reachable from here.

| ProjectBridge feature | How it works there | GreenThread equivalent |
| --- | --- | --- |
| Email and password | bcrypt (12 rounds), password 8–128 characters | Supabase Auth (already hashes with bcrypt); set the same length rule |
| Google sign-in | Google ID token checked with `google-auth-library`; linked by Google ID, else by verified email, else a new account | Supabase Auth Google provider, same linking rules |
| Session | Random 32-byte token in an `httpOnly`, `SameSite=Lax` cookie (`pb_session`), only its SHA-256 stored, 7-day expiry | Supabase session cookies through `@supabase/ssr`, refreshed in `proxy.ts` |
| Account status | ACTIVE, RESTRICTED, SUSPENDED, BANNED, re-checked on every request; blocked users lose all sessions | New `profiles.status`, checked in `proxy.ts` and in an RLS helper |
| Role on sign-up | Always the lowest role; any `role` sent by the client is stripped | No role on sign-up; roles come only from a factory admin’s invite |
| Forgot password | Same reply whether or not the email exists; single-use link, only its hash stored, 1-hour expiry | Supabase `resetPasswordForEmail` with a 1-hour link and the same neutral reply |
| Reset password | Signs out every device | `updateUser` then `signOut({ scope: 'global' })` |
| Sign-in errors | One message for wrong email or wrong password; a dummy hash keeps timing equal | One message: “Incorrect email or password.” |
| Rate limits | Failed sign-ins per IP and email, 15-minute window; separate limit for emails sent | Supabase Auth rate limits plus a small limiter on GreenThread’s own auth routes |
| Cross-site protection | `checkOrigin` refuses state-changing requests from other origins; HTTPS redirect in production | Same origin check on `/api/v1` write routes |
| Audit | LOGIN\_SUCCEEDED, LOGIN\_FAILED, LOGIN\_BLOCKED, GOOGLE\_LINKED, PASSWORD\_RESET, USER\_REGISTERED | Same events in GreenThread’s `audit_log` |
| Sign-in options | `GET /api/accounts/config` tells the client if Google is enabled | Show the Google button only when the provider is configured |

## Target design for GreenThread

Anyone can create an account, but an account sees nothing until it creates its own factory or accepts an invite; roles only ever come from a factory admin.

### Sign-up and sign-in methods

| Method | Rules |
| --- | --- |
| Email and password | Name (2–80 characters), email, password (8–128 characters). Email confirmation on in the hosted project, off locally |
| Google | Supabase Google provider. Only Google accounts with a verified email. Button shown only when the provider is configured |
| Invite link | A factory admin invites by email and role; the invitee signs up or signs in with that email and the invite is claimed |

### Account linking (ProjectBridge rule)

- Google sign-in with an email that already has an account links to it only if that email is verified.
- If the existing account’s email was never confirmed, treat it as untrusted: remove its password, sign out its sessions and cancel its unused reset links before linking, exactly as ProjectBridge’s `linkGoogle` does.

### Invites

- An invite is claimed only by a user whose email is **confirmed** (by the email link or by Google). This stops someone signing up with another person’s email to take their invite.
- Invites expire after 7 days and can be revoked by the admin.
- Auditors keep the fixed `valid_until` window that `factory_members` already supports.

### Account status

| Status | Effect |
| --- | --- |
| active | Normal use |
| restricted | Can sign in and read; every write route returns 403 “Your account is restricted” |
| suspended | Cannot sign in; all sessions signed out |
| banned | Same as suspended, with a different message |

Status lives in `profiles.status`. It is checked on every page load in `proxy.ts` and in the database: `is_member()` returns false for a suspended or banned user, so row-level security also blocks them even with a live token. Only a platform admin can change it, and each change is written to auth\_events with a reason.

### Sessions

- Supabase access tokens last 1 hour (`jwt_expiry = 3600`, already set) and refresh automatically; refresh token rotation stays on.
- Sign-in lasts at most 7 days without activity, matching ProjectBridge.
- A “Sign out of all devices” button in Settings (`signOut({ scope: 'global' })`).
- A password reset or status change to suspended or banned signs out every device.

### Audit events

Write these to the new `auth_events` table (see Security rules), not to the factory `audit_log`, because most happen before a user belongs to any factory: `USER_REGISTERED`, `USER_REGISTERED_GOOGLE`, `LOGIN_SUCCEEDED`, `LOGIN_FAILED`, `LOGIN_BLOCKED`, `GOOGLE_LINKED`, `PASSWORD_RESET_REQUESTED`, `PASSWORD_RESET`, `INVITE_CLAIMED`, `STATUS_CHANGED`, `SIGNED_OUT_ALL`. Never store a password, token or full IP address; keep the IP truncated to /24.

## Screens and flows

All auth screens use the frontend plan’s design (ink surface, cotton card, Bangla and English) and share one layout.

### Screens

| Route | Purpose |
| --- | --- |
| `/login` | Email and password, “Continue with Google”, links to sign-up and forgot password |
| `/signup` | Name, email, password, “Continue with Google”; email prefilled from an invite link |
| `/check-email` | “We sent a link to your email” after sign-up or forgot password, with a resend button (rate limited) |
| `/forgot-password` | Email only; always shows the same neutral reply |
| `/reset-password` | New password twice; reached from the email link |
| `/auth/callback` | Route handler that finishes Google sign-in and email links, then redirects to `next` |
| `/account-blocked` | Explains a suspended or banned account and how to contact the GreenThread team |
| `/app/settings` → Security tab | Change password, linked sign-in methods, sign out of all devices |
| `/app/admin/users` | Platform admins only: search users, change status with a reason |

### Flows

1. **Sign up by email:** `/signup` → `/check-email` → click the link → `/auth/callback` → `/app`. Any pending invite for that email is claimed, then the user lands on that factory.
2. **Sign up or in with Google:** “Continue with Google” → Google → `/auth/callback` → account linked or created by the linking rules → invite claimed → `/app`.
3. **Sign in:** `/login` → `/app`, or back to the `next` page they wanted. `next` is accepted only when it starts with `/app` (already the rule today), so it cannot redirect to another site.
4. **Forgot password:** `/forgot-password` → neutral reply → email link (1 hour) → `/reset-password` → every device signed out → `/login` with “Password changed, please sign in”.
5. **Invite:** admin invites from Settings → Members → email with a link to `/signup?email=...` or `/login?email=...` → flow 1, 2 or 3.
6. **Blocked account:** any page load sees `suspended` or `banned` → sessions cleared → `/account-blocked`.

### Messages (same in Bangla and English)

| Case | Message |
| --- | --- |
| Wrong email or password | “Incorrect email or password.” |
| Email already registered | “An account with this email already exists. Try signing in or resetting your password.” |
| Forgot password, any email | “If an account exists for that email, a reset link is on its way.” |
| Too many attempts | “Too many attempts. Please wait 15 minutes and try again.” |
| Expired or used link | “This link is invalid or has expired. Please request a new one.” |
| Google email not verified | “Your Google account’s email is not verified.” |

## Security rules

> **Changed on 25 December 2026:** the product owner asked for clear reasons. The pages now tell a
> wrong password from an unknown email, and a reset for an unknown email says so. These answers are
> limited to 10 for one email and 50 for one network in 15 minutes.

These rules come from ProjectBridge’s server code and apply to every auth change.

### Do

- Keep Supabase Auth as the only identity system, so `auth.uid()` and every RLS policy keep working.
- Use the same message for unknown email and wrong password, and the same reply for every forgot-password request.
- Accept `next` redirects only for paths starting with `/app`.
- Refuse `/api/v1` write requests whose `Origin` is not the app’s own origin (ProjectBridge’s `checkOrigin`), allowing `localhost` only in development.
- Redirect HTTP to HTTPS in production, using `APP_URL`, never the `Host` header.
- Set Supabase Auth rate limits in `supabase/config.toml` (`[auth.rate_limit]`) for sign-in, sign-up, email sending and token refresh, and add a per-IP and per-email limiter on GreenThread’s own auth routes (15-minute window, failed attempts only).
- Store auth events in a new `auth_events` table (user, event, truncated IP, user agent, time). Users see their own events; platform admins see all.
- Keep the Google client secret and SMTP password in Supabase and Vercel secret settings only, never in the repo or the browser.
- Set up custom SMTP (for example Resend or Brevo) in the hosted project. Supabase’s built-in email sender allows only a few emails per hour, which a live demo can use up. Locally, read the emails in Mailpit at http://127.0.0.1:54324.

### Do not

- Do not let the client choose a role at sign-up. Strip any `role` field.
- Do not claim an invite for an unconfirmed email.
- Do not log passwords, tokens, reset links or full IP addresses.
- Do not expose the service-role or secret key to the browser.
- Do not turn off email confirmation in the hosted project.

### Optional, after the final

- CAPTCHA on sign-up and forgot password (Supabase supports Cloudflare Turnstile and hCaptcha).
- Two-factor sign-in (TOTP) for factory admins and compliance officers, who approve passports.

## Build order, checklist and prompt

Phase 1 is small enough to finish before the final on 26 December; phases 2–4 can follow if time is short.

| Phase | Work | When |
| --- | --- | --- |
| 1 | Sign-up page, forgot and reset password, `/check-email`, `/auth/callback`, neutral messages, invite claim only for confirmed emails, password length rule, Bangla and English text | Before 26 Dec |
| 2 | Google sign-in with the linking rules; button shown only when configured | After the final, or before if time allows |
| 3 | `profiles.status`, checks in `proxy.ts` and `is_member()`, `/account-blocked`, admin users page | After the final |
| 4 | `auth_events`, rate limits, origin check, HTTPS redirect, sign out of all devices, security tab | After the final |

### Checklist

- [ ] All existing tests pass, and every RLS policy still works.
- [ ] Unknown email and wrong password show the same message.
- [ ] Forgot password shows the same reply for any email.
- [ ] A reset link works once, expires in 1 hour and signs out every device.
- [ ] A sign-up sent with `role` in the body still gets no role.
- [ ] An invite is not claimed by an unconfirmed email.
- [ ] A suspended user is signed out on the next page load and RLS returns no rows for them.
- [ ] `next=https://evil.example` is ignored.
- [ ] Every auth screen works in Bangla and English, at phone and desktop widths.
- [ ] Demo accounts (`admin@`, `energy@`, `merch@`, `auditor@`, `buyer@demo.greenthread.test`) still sign in.

### Your manual steps

1. **For Google sign-in (phase 2):** create an OAuth client in Google Cloud Console (APIs & Services → Credentials → OAuth client ID → Web application). Add `http://127.0.0.1:54321/auth/v1/callback` for local and your hosted Supabase project’s `/auth/v1/callback` address as redirect URIs. Put the client ID and secret in `supabase/config.toml` env variables locally and in the Supabase dashboard (Authentication → Providers → Google) for the hosted project.
2. **For the hosted project:** add your web app’s address and `/auth/callback` under Authentication → URL Configuration, and set up custom SMTP.

### Prompt to give Claude Code

Export this doc as Markdown, save it as `docs/greenthread-auth-plan.md`, start Claude Code in plan mode (Shift+Tab), then paste:

```text
The GreenThread backend, frontend redesign and Gemini switch are already built.
Read docs/greenthread-auth-plan.md and follow it.

Keep Supabase Auth as the only identity system: every RLS policy uses
auth.uid(), so do not add a separate session table or password store. Copy
ProjectBridge's account behaviour and safety rules as the plan describes, not
its Express and Prisma code.

Start by listing every file that touches auth today (login page, proxy.ts,
lib/supabase-*.ts, SignOut, invite_member, supabase/config.toml) and the files
you will create or change. Stop and show me that list before writing code.

Then build phase 1 only. Make every schema change through a NEW migration and
never edit old migrations. Every new string goes through i18next in en and bn.
Use the frontend plan's design for the auth screens.

After phase 1, run npm run build, npm run typecheck and all tests, test each
flow on the local stack (read the emails in Mailpit at http://127.0.0.1:54324),
commit, and give me a short summary with screenshots of the auth screens at
375 px and 1280 px. Then ask me before starting phase 2.
```
