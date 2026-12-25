import { authRoute } from "@/lib/auth-route";

// POST /api/v1/auth/error-code {code, status}: a sign-in error code this app has no message for,
// met in a browser. Only a code and a number reach the log, never what someone typed.
export const POST = authRoute(async (body) => {
  const { code, status } = (body ?? {}) as { code?: unknown; status?: unknown };
  if (typeof code === "string" && /^[A-Za-z_]{1,60}$/.test(code)) {
    console.error(`auth in the browser: unknown error code "${code}" (status ${Number.isInteger(status) ? status : 0})`);
  }
  return { data: null };
});
