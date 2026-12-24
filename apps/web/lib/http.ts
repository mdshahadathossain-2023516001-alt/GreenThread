// Error format, PostgREST error mapping and cursor pagination shared by every
// /api/v1 route. Pure functions (no Next.js imports) so they can be unit tested.
import type { ZodError } from "zod";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function errorBody(code: string, message: string, details?: unknown) {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

export function json(data: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  if (!headers.has("cache-control")) headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { ...init, headers });
}

export function errorResponse(e: unknown): Response {
  if (e instanceof ApiError) {
    const retryAfter = (e as ApiError & { retryAfter?: number }).retryAfter;
    const headers = retryAfter ? { "retry-after": String(retryAfter) } : undefined;
    return json(errorBody(e.code, e.message, e.details), { status: e.status, headers });
  }
  console.error("unhandled API error", e);
  return json(errorBody("internal", "something went wrong"), { status: 500 });
}

export function fromZod(e: ZodError): ApiError {
  const issues = e.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
  const first = issues[0];
  return new ApiError(422, "validation_failed", first ? `${first.path || "body"}: ${first.message}` : "invalid input", issues);
}

// Hints our database functions attach to a refusal, sent on as the error code so the screen can translate it.
const HINTS = new Set(["account_restricted", "account_blocked", "admin_role_locked", "own_role", "own_passport", "already_member",
  "already_buyer", "buyer_unverified", "buyer_domain", "buyer_domain_missing"]);

type PgError = { code?: string; message?: string; details?: string | null; hint?: string | null };

// Map a PostgREST / Postgres error to an HTTP error. Messages raised by our
// own functions are safe to show; constraint names and SQL are not exposed.
export function fromPostgrest(err: PgError, notFound = "not found"): ApiError {
  const code = err.code ?? "";
  const msg = err.message ?? "database error";
  switch (code) {
    case "42501": // insufficient_privilege (RLS or our own checks)
      if (err.hint && HINTS.has(err.hint)) return new ApiError(403, err.hint, msg);
      return new ApiError(403, "forbidden", /row-level security/i.test(msg) ? "you do not have access to this" : msg);
    case "PGRST116": // .single() found no row
    case "P0002": // no_data_found
      return new ApiError(404, "not_found", code === "P0002" ? msg : notFound);
    case "23505":
      return new ApiError(409, "conflict", "a record with these values already exists");
    case "23503":
      return new ApiError(422, "invalid_reference", "a referenced record does not exist");
    case "23514": // check_violation (constraints and our raise ... errcode = 'check_violation')
      if (err.hint && HINTS.has(err.hint)) return new ApiError(422, err.hint, msg);
      return new ApiError(422, "check_failed", /violates check constraint/.test(msg) ? "a value is out of range" : msg);
    case "23502":
      return new ApiError(422, "missing_value", "a required value is missing");
    case "22P02":
    case "22007":
    case "22008":
      return new ApiError(422, "invalid_value", "a value has the wrong format");
    case "23P01":
      return new ApiError(409, "conflict", "overlaps an existing record");
    case "P0001":
      return new ApiError(422, "rejected", msg);
    case "PGRST301":
    case "PGRST302":
      return new ApiError(401, "unauthorized", "sign in again");
    default:
      return new ApiError(500, "database_error", "database error");
  }
}

// Opaque keyset cursor: base64url of [sortValue, id].
export function encodeCursor(value: string | number, id: string): string {
  return Buffer.from(JSON.stringify([value, id])).toString("base64url");
}

export function decodeCursor(cursor: string | undefined): { value: string | number; id: string } | null {
  if (!cursor) return null;
  try {
    const v = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    if (Array.isArray(v) && v.length === 2 && (typeof v[0] === "string" || typeof v[0] === "number")
        && typeof v[1] === "string" && /^[0-9a-f-]{36}$/i.test(v[1])) {
      return { value: v[0], id: v[1] };
    }
  } catch {
    /* fall through */
  }
  throw new ApiError(400, "invalid_cursor", "cursor is not valid");
}

// PostgREST `or` filter for "rows after the cursor" in (col dir, id dir) order.
export function afterCursorFilter(col: string, dir: "asc" | "desc", c: { value: string | number; id: string }): string {
  const op = dir === "desc" ? "lt" : "gt";
  const v = typeof c.value === "number" ? String(c.value) : `"${String(c.value).replace(/["\\]/g, "")}"`;
  return `${col}.${op}.${v},and(${col}.eq.${v},id.${op}.${c.id})`;
}

export function page<T extends { id: string }>(rows: T[], limit: number, sortKey: keyof T) {
  const hasMore = rows.length > limit;
  const data = hasMore ? rows.slice(0, limit) : rows;
  const last = data[data.length - 1];
  const sv = last?.[sortKey];
  return {
    data,
    next_cursor: hasMore && last ? encodeCursor(typeof sv === "number" ? sv : String(sv), last.id) : null,
  };
}
