// Account status (profiles.status, docs/greenthread-auth-plan.md). The database enforces
// it (20261224000002_account_status.sql); this only decides what the person is shown.
export function isBlocked(status: unknown): status is "suspended" | "banned" {
  return status === "suspended" || status === "banned";
}
