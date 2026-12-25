// Two-step sign-in. The database enforces it (20261224000006_sign_in_security.sql);
// this only decides what the person is shown.
type Factors = { factors?: { status: string }[] | null } | null | undefined;

/** One claim of a token. Only read here, never trusted. */
export function tokenClaim(accessToken: string | undefined, claim: "aal" | "session_id"): string | null {
  try {
    return JSON.parse(atob(accessToken!.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))[claim] ?? null;
  } catch {
    return null;
  }
}

/** Two-step sign-in is on, and this session has not entered the code yet. */
export function needsCode(user: Factors, accessToken: string | undefined): boolean {
  return !!user?.factors?.some((f) => f.status === "verified") && tokenClaim(accessToken, "aal") !== "aal2";
}
