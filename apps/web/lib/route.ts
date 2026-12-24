// Route wrapper: authentication, the write rate limit, Zod validation and the
// {"error": {code, message}} format for every /api/v1 handler.
import type { z } from "zod";
import { Id } from "@greenthread/schema";
import { isBlocked } from "./account-status";
import { ApiError, errorResponse, fromPostgrest, fromZod, json } from "./http";
import { userFromRequest, type DB, type UserContext } from "./supabase";

export const WRITE_LIMIT_PER_MINUTE = 60;

export type Ctx<P> = UserContext & { req: Request; params: P };
type Handler<P> = (ctx: Ctx<P>) => Promise<Response | unknown>;
type Segment<P> = { params: Promise<P> };

/** `whileRestricted`: a restricted account may still use this route. */
export function route<P = Record<string, never>>(opts: { write?: boolean; whileRestricted?: boolean }, handler: Handler<P>) {
  return async (req: Request, segment: Segment<P>): Promise<Response> => {
    try {
      const params = await segment.params;
      const user = await userFromRequest(req);
      await Promise.all([
        opts.write && rateLimit(user.supabase),
        req.method !== "GET" && requireActive(user.supabase, opts.whileRestricted),
      ]);
      const out = await handler({ ...user, req, params });
      return out instanceof Response ? out : json(out);
    } catch (e) {
      return errorResponse(e);
    }
  };
}

/**
 * Only active accounts change anything. The database refuses the write as well (also
 * when Supabase is called directly); this answers before any work is done, and covers
 * requests that write nothing themselves, such as a question to the assistant.
 */
async function requireActive(supabase: DB, whileRestricted = false) {
  const { data, error } = await supabase.rpc("my_account_status");
  if (error) return console.error("account status check failed", error.code);   // the database still decides
  if (isBlocked(data)) throw new ApiError(403, "account_blocked", "Your account is blocked.");
  if (data === "restricted" && !whileRestricted) throw new ApiError(403, "account_restricted", "Your account is restricted.");
}

/** 60 writes per minute per user, counted in Postgres (works across serverless instances). */
export async function rateLimit(supabase: DB, bucket = "api_write") {
  const { data, error } = await supabase.rpc("hit_rate_limit", {
    p_bucket: bucket,
    p_limit: WRITE_LIMIT_PER_MINUTE,
    p_window_seconds: 60,
  });
  if (error) throw fromPostgrest(error);
  if (data === false) {
    const retry = 60 - (Math.floor(Date.now() / 1000) % 60);
    throw Object.assign(new ApiError(429, "rate_limited", `limit is ${WRITE_LIMIT_PER_MINUTE} writes per minute`), {
      retryAfter: retry,
    });
  }
}

export async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "request body must be JSON");
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw fromZod(r.error);
  return r.data;
}

export function query<S extends z.ZodType>(req: Request, schema: S): z.infer<S> {
  const params = Object.fromEntries(new URL(req.url).searchParams);
  const r = schema.safeParse(params);
  if (!r.success) throw fromZod(r.error);
  return r.data;
}

export function id(value: string, what = "id"): string {
  if (!Id.safeParse(value).success) throw new ApiError(404, "not_found", `${what} not found`);
  return value;
}

export type Role = "factory_admin" | "energy_manager" | "merchandiser" | "auditor" | "compliance_officer";

/**
 * Require one of `roles` in the factory. Non-members get 404 (no hint that the
 * factory exists); members without the role get 403.
 */
export async function requireRole(supabase: DB, factoryId: string, roles: Role[] | null) {
  const { data, error } = await supabase.rpc("is_member", { fid: factoryId, roles: roles ?? undefined });
  if (error) throw fromPostgrest(error);
  if (data) return;
  if (roles) {
    const { data: any } = await supabase.rpc("is_member", { fid: factoryId });
    if (any) throw new ApiError(403, "forbidden", `needs one of these roles: ${roles.join(", ")}`);
  }
  throw new ApiError(404, "not_found", "factory not found");
}

/** GreenThread's own staff; everyone else gets 404 (no hint that the page exists). */
export async function requirePlatformAdmin(supabase: DB) {
  const { data, error } = await supabase.rpc("is_platform_admin");
  if (error) throw fromPostgrest(error);
  if (data !== true) throw new ApiError(404, "not_found", "not found");
}

/** The buyer organisation's own admin. Outsiders get 404, its other buyers 403. */
export async function requireBuyerAdmin(supabase: DB, org: string, user: string) {
  const { data, error } = await supabase.from("buyer_org_members").select("role").eq("buyer_org_id", org).eq("user_id", user).maybeSingle();
  if (error) throw fromPostgrest(error);
  if (!data) throw new ApiError(404, "not_found", "buyer organisation not found");
  if (data.role !== "buyer_admin") throw new ApiError(403, "forbidden", "needs the role buyer_admin");
}

/** Load an order the caller can see (RLS) or 404. */
export async function loadOrder(supabase: DB, orderId: string) {
  const { data, error } = await supabase.from("orders").select("*").eq("id", id(orderId, "order")).maybeSingle();
  if (error) throw fromPostgrest(error);
  if (!data) throw new ApiError(404, "not_found", "order not found");
  return data;
}
