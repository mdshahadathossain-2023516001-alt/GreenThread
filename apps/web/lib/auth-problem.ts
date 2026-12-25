import { authMessage, type AuthErrorLike, type AuthMessage } from "./auth-rules";

/** The message for an error met in the browser. One we do not know gets the general
 *  message, and its code (nothing else) goes to the server log. */
export function authProblem(e: AuthErrorLike): AuthMessage {
  const m = authMessage(e);
  if (m === "generic") {
    void fetch("/api/v1/auth/error-code", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: e.code ?? e.name ?? "none", status: e.status ?? 0 }), keepalive: true,
    }).catch(() => null);
  }
  return m;
}
