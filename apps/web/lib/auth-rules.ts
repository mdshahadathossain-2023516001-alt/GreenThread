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

export type FieldError = "name_length" | "password_short" | "password_long" | "password_mismatch";

export function nameError(name: string): FieldError | null {
  const n = [...name.trim()].length;
  return n < NAME_MIN || n > NAME_MAX ? "name_length" : null;
}

export function passwordError(password: string): FieldError | null {
  if ([...password].length < PASSWORD_MIN) return "password_short";
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) return "password_long";
  return null;
}

export type AuthMessage = "failed" | "not_confirmed" | "exists" | "rate_limited" | "link_invalid"
  | "password_weak" | "password_same" | "google_unverified" | "google_failed" | "code_wrong" | "generic";

type AuthErrorLike = { code?: string; status?: number };

/** The message for a Supabase Auth error. An unknown email and a wrong password are
 *  the same Supabase error, and so the same message. */
export function authMessage(e: AuthErrorLike): AuthMessage {
  switch (e.code) {
    case "invalid_credentials": return "failed";
    // only returned when the password was right
    case "email_not_confirmed": return "not_confirmed";
    case "user_already_exists":
    case "email_exists": return "exists";
    case "weak_password": return "password_weak";
    case "same_password": return "password_same";
    case "provider_email_needs_verification": return "google_unverified";
    case "mfa_verification_failed":
    case "mfa_challenge_expired": return "code_wrong";
    case "otp_expired":
    case "session_not_found":
    case "session_expired": return "link_invalid";
  }
  return e.status === 429 || e.code?.startsWith("over_") ? "rate_limited" : "generic";
}

/** The sign-in page's message for /login?error=..., set only by /auth/callback. */
export function callbackError(error: string | null): AuthMessage | null {
  switch (error) {
    case "link": return "link_invalid";
    case "google": return "google_failed";
    case "google_unverified": return "google_unverified";
    default: return null;
  }
}

/** Where /auth/callback sends someone whose Google sign-in did not finish. Closing
 *  Google's window is a choice, not an error, so it shows no message. */
export function googleFailurePath(q: URLSearchParams): string {
  if (q.get("error") === "access_denied" && !q.get("error_code")) return "/login";
  return q.get("error_code") === "provider_email_needs_verification" ? "/login?error=google_unverified" : "/login?error=google";
}
