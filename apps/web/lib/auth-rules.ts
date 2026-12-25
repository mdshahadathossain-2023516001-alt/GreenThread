// Rules shared by the auth screens and the routes behind them
// (docs/greenthread-auth-roles-security-plan.md). What a form accepts: lib/validation/password.ts.

export const RESET_PATH = "/reset-password";
/** Where both emails come back to. Supabase accepts only addresses on its redirect list, letter for letter. */
export const CONFIRM_PATH = "/auth/confirm";
export const RESET_LINK_PATH = `${CONFIRM_PATH}?next=${RESET_PATH}`;
/** Holds the page to open after Google, so the return address is always exactly /auth/callback. */
export const GOOGLE_NEXT_COOKIE = "gt_google_next";

/** After the code of two-step sign-in: the app, or the new password. */
export function afterCode(next: string | null | undefined): string {
  return next === RESET_PATH ? RESET_PATH : safeNext(next);
}

/** Where to go after signing in: a path inside the app, or /app. Anything else
 *  (another site, "//host", "/\host", "/apple") is ignored. */
export function safeNext(next: string | null | undefined): string {
  if (!next || !/^\/app(?:[/?#]|$)/.test(next) || /[\\\u0000-\u001f]/.test(next)) return "/app";
  const u = new URL(next, "http://localhost");
  // "/app/../login" leaves /app once the browser resolves it
  return u.origin === "http://localhost" && /^\/app(?:\/|$)/.test(u.pathname) ? u.pathname + u.search + u.hash : "/app";
}

/** Why no reset email can be sent: reset_refused (20261225000002_sign_in_reasons.sql). */
const REFUSALS = ["no_account", "rate_limited"] as const;
export type Refusal = (typeof REFUSALS)[number];
export const refusal = (x: unknown): Refusal | null => REFUSALS.find((r) => r === x) ?? null;

const MESSAGES = [...REFUSALS, "failed", "not_confirmed", "exists", "link_invalid", "link_browser", "password_weak",
  "password_leaked", "password_same", "email_invalid", "signup_closed", "account_blocked", "google_unverified", "google_failed",
  "code_wrong", "offline", "session_ended", "code_needed", "generic"] as const;
export type AuthMessage = (typeof MESSAGES)[number];
export const isAuthMessage = (x: unknown): x is AuthMessage => MESSAGES.some((m) => m === x);

export type AuthErrorLike = { name?: string; code?: string; status?: number; message?: string; reasons?: string[] };

/** The message (locales: auth:errors.*) for a Supabase Auth error. A wrong password and an
 *  unknown email get the same one, as Supabase itself answers. */
export function authMessage(e: AuthErrorLike): AuthMessage {
  switch (e.code) {
    case "invalid_credentials": return "failed";
    // only returned when the password was right
    case "email_not_confirmed": return "not_confirmed";
    case "user_already_exists":
    case "email_exists": return "exists";
    case "weak_password": return e.reasons?.includes("pwned") ? "password_leaked" : "password_weak";
    case "email_address_invalid":
    case "email_address_not_authorized": return "email_invalid";
    case "signup_disabled":
    case "email_provider_disabled": return "signup_closed";
    case "user_banned": return "account_blocked";
    case "same_password": return "password_same";
    case "provider_email_needs_verification": return "google_unverified";
    case "mfa_verification_failed":
    case "mfa_challenge_expired": return "code_wrong";
    case "otp_expired":
    case "session_not_found":
    case "session_expired": return "link_invalid";
    case "refresh_token_not_found":
    case "refresh_token_already_used":
    case "no_authorization":
    case "bad_jwt": return "session_ended";
    case "insufficient_aal": return "code_needed";
  }
  if (e.status === 429 || e.code?.startsWith("over_")) return "rate_limited";
  if (e.name === "AuthSessionMissingError") return "session_ended";
  // the request never arrived, or Supabase has a fault
  if (e.name === "AuthRetryableFetchError" || e.code === "request_timeout" || e.code === "hook_timeout" || (e.status ?? 0) >= 500) return "offline";
  return "generic";
}

/** Under which field a message belongs; the others stand above the form. */
export function messageField(m: AuthMessage | null): "email" | "password" | null {
  switch (m) {
    case "exists":
    case "email_invalid":
    case "no_account": return "email";
    case "password_weak":
    case "password_leaked":
    case "password_same": return "password";
    default: return null;
  }
}

/** The sign-in page's message for /login?error=..., set only by lib/auth-finish.ts. */
export function callbackError(error: string | null): AuthMessage | null {
  switch (error) {
    case "link": return "link_invalid";
    case "google": return "google_failed";
    case "google_unverified": return "google_unverified";
    default: return null;
  }
}

/** The forgot-password page's message for ?error=..., set only by lib/auth-finish.ts. */
export function resetLinkError(error: string | null): AuthMessage | null {
  return error === "link" ? "link_invalid" : error === "browser" ? "link_browser" : null;
}

/** Where /auth/callback sends someone whose Google sign-in did not finish. Closing
 *  Google's window is a choice, not an error, so it shows no message. */
export function googleFailurePath(q: URLSearchParams): string {
  if (q.get("error") === "access_denied" && !q.get("error_code")) return "/login";
  return q.get("error_code") === "provider_email_needs_verification" ? "/login?error=google_unverified" : "/login?error=google";
}
