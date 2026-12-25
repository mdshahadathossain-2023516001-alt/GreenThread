// Rules shared by the auth screens and /auth/callback (docs/greenthread-auth-plan.md).
// Supabase Auth enforces its own limits too; these give the person a clear message first.

export const NAME_MIN = 2;
export const NAME_MAX = 80;
export const PASSWORD_MIN = 8;
/** Supabase Auth refuses more than 72 bytes (the bcrypt limit), not characters:
 *  a Bangla letter is 3 bytes. */
export const PASSWORD_MAX_BYTES = 72;

export const RESET_PATH = "/reset-password";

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

export type FieldError = "name_length" | "password_mismatch";

export function nameError(name: string): FieldError | null {
  const n = [...name.trim()].length;
  return n < NAME_MIN || n > NAME_MAX ? "name_length" : null;
}

export type PasswordProblem = "length" | "lower" | "upper" | "digit" | "symbol" | "long";

/** Everything a new password still needs, in the order shown. The hosted project asks for
 *  the same four kinds of character (Authentication > Passwords), from exactly these sets. */
export function passwordProblems(password: string): PasswordProblem[] {
  const missing: [PasswordProblem, boolean][] = [
    ["length", [...password].length < PASSWORD_MIN],
    ["upper", !/[A-Z]/.test(password)],
    ["lower", !/[a-z]/.test(password)],
    ["digit", !/[0-9]/.test(password)],
    ["symbol", !/[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/.test(password)],
    ["long", new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES],
  ];
  return missing.filter(([, x]) => x).map(([k]) => k);
}

/** Reasons from login_refused and reset_refused (20261225000002_sign_in_reasons.sql). */
const REFUSALS = ["wrong_password", "no_account", "no_password", "rate_limited"] as const;
export type Refusal = (typeof REFUSALS)[number];
export const refusal = (x: unknown): Refusal | null => REFUSALS.find((r) => r === x) ?? null;

export type AuthMessage = Refusal | "failed" | "not_confirmed" | "exists" | "link_invalid" | "link_used" | "link_browser"
  | "password_weak" | "password_leaked" | "password_same" | "email_invalid" | "email_too_soon" | "email_limit" | "signup_closed"
  | "account_blocked" | "google_unverified" | "google_failed" | "code_wrong" | "offline"
  | "session_ended" | "code_needed" | "auth_timeout" | "auth_down" | "generic";

type AuthErrorLike = { name?: string; code?: string; status?: number; message?: string; reasons?: string[] };

/** The message for a Supabase Auth error. For an unknown email and for a wrong password
 *  Supabase gives the same error; login_refused tells them apart. */
export function authMessage(e: AuthErrorLike): AuthMessage {
  // the request never reached Supabase
  if (e.name === "AuthRetryableFetchError" && !e.status) return "offline";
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
    // one email a minute for each address, and a limit an hour for the whole project
    case "over_email_send_rate_limit": return /after \d+ seconds/.test(e.message ?? "") ? "email_too_soon" : "email_limit";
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
    case "request_timeout":
    case "hook_timeout": return "auth_timeout";
  }
  if (e.status === 429 || e.code?.startsWith("over_")) return "rate_limited";
  if (e.name === "AuthSessionMissingError") return "session_ended";
  return e.status && e.status >= 500 ? "auth_down" : "generic";
}

/** The sign-in page's message for /login?error=..., set only by /auth/callback. */
export function callbackError(error: string | null): AuthMessage | null {
  switch (error) {
    case "link": return "link_used";
    case "google": return "google_failed";
    case "google_unverified": return "google_unverified";
    default: return null;
  }
}

/** The forgot-password page's message for ?error=..., set only by /auth/callback. */
export function resetLinkError(error: string | null): AuthMessage | null {
  return error === "link" ? "link_invalid" : error === "browser" ? "link_browser" : null;
}

/** Where /auth/callback sends someone whose Google sign-in did not finish. Closing
 *  Google's window is a choice, not an error, so it shows no message. */
export function googleFailurePath(q: URLSearchParams): string {
  if (q.get("error") === "access_denied" && !q.get("error_code")) return "/login";
  return q.get("error_code") === "provider_email_needs_verification" ? "/login?error=google_unverified" : "/login?error=google";
}
