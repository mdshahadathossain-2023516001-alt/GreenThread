// Shared API contracts: database types generated from Postgres (database.types.ts)
// plus the Zod schemas the /api/v1 routes validate request bodies with.
import { z } from "zod";

export type { Database, Json, Tables, Enums } from "./database.types.ts";

// z.guid(): any 8-4-4-4-12 hex id (seed and test ids are not all RFC 4122 v4).
export const Id = z.guid();

export const MEMBER_ROLES = ["factory_admin", "energy_manager", "merchandiser", "auditor", "compliance_officer"] as const;
export const LINE_TYPES = ["cutting", "sewing", "washing", "finishing", "utility"] as const;
export const ENERGY_SOURCES = ["grid_electricity", "diesel", "natural_gas", "lpg", "solar", "steam"] as const;
export const METER_UNITS = ["kWh", "m3", "L", "kg"] as const;
export const GROUPS = ["line", "source", "day", "hour", "month"] as const;

export const Pagination = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().max(200).optional(),
});

/** Roles a factory admin may give; admin roles are granted only in Supabase. */
export const ASSIGNABLE_ROLES = ["energy_manager", "merchandiser", "auditor", "compliance_officer"] as const;

export const InviteMember = z
  .object({
    email: z.email(),
    role: z.enum(MEMBER_ROLES),
    valid_until: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((v) => v.role !== "auditor" || v.valid_until, {
    message: "auditor access needs an end date (valid_until)",
    path: ["valid_until"],
  });

// A member's whole role in one step; factory_admin is refused by the database.
export const UpdateMember = z.object({
  role: z.enum(MEMBER_ROLES),
  extra_roles: z.array(z.enum(MEMBER_ROLES)).max(1).default([]),
  valid_until: z.iso.datetime({ offset: true }).nullish(),
});

export const CreateLine = z.object({
  name: z.string().trim().min(1).max(100),
  type: z.enum(LINE_TYPES),
});

export const RegisterMeter = z
  .object({
    name: z.string().trim().min(1).max(100),
    energy_source: z.enum(ENERGY_SOURCES),
    unit: z.enum(METER_UNITS),
    line_id: Id.nullish(),
    device_id: z.string().trim().max(100).nullish(),
    max_per_minute: z.number().positive().max(1e6).default(1000),
  })
  .refine(
    (m) => ({ grid_electricity: "kWh", solar: "kWh", natural_gas: "m3", diesel: "L", lpg: "L", steam: "kg" })[m.energy_source] === m.unit,
    { message: "unit does not match the energy source", path: ["unit"] },
  );

export const CsvMapping = z
  .object({
    timestamp_column: z.string().min(1),
    value_column: z.string().min(1),
    meter_id: Id.optional(),
    meter_column: z.string().optional(),
    unit: z.enum(["kWh", "Wh", "MWh", "m3", "ft3", "L", "gal", "kg"]).optional(),
    timestamp_format: z.string().max(64).optional(),
    timezone: z.string().max(64).optional(),
    cumulative: z.boolean().default(false),
    interval_minutes: z.number().int().min(1).max(1440).optional(),
  })
  .refine((m) => m.meter_id || m.meter_column, { message: "give meter_id or meter_column", path: ["meter_id"] });

export const ReviewBill = z.object({
  status: z.enum(["approved", "rejected", "pending_review"]),
  provider: z.string().max(100).nullish(),
  period_start: z.iso.date().optional(),
  period_end: z.iso.date().optional(),
  energy_source: z.enum(ENERGY_SOURCES).optional(),
  quantity: z.number().positive().optional(),
  unit: z.enum(METER_UNITS).optional(),
  cost_bdt: z.number().nonnegative().nullish(),
});

export const EmissionsQuery = z
  .object({
    from: z.iso.datetime({ offset: true }).or(z.iso.date()),
    to: z.iso.datetime({ offset: true }).or(z.iso.date()),
    group: z
      .string()
      .default("day")
      .transform((s) => s.split(",").map((g) => g.trim()).filter(Boolean))
      .pipe(z.array(z.enum(GROUPS)).min(1)),
  })
  .refine((q) => new Date(q.from) < new Date(q.to), { message: "from must be before to", path: ["to"] })
  .refine((q) => new Date(q.to).getTime() - new Date(q.from).getTime() <= 400 * 86400_000, {
    message: "ranges are limited to 400 days",
    path: ["to"],
  });

export const UpdateRecommendation = z
  .object({
    status: z.enum(["done", "rejected"]),
    reason: z.string().trim().max(1000).optional(),
  })
  .refine((v) => v.status !== "rejected" || (v.reason && v.reason.length >= 3), {
    message: "a reason is required when rejecting",
    path: ["reason"],
  });

export const CreateOrder = z
  .object({
    po_number: z.string().trim().min(1).max(100),
    product: z.string().trim().min(1).max(300),
    pieces: z.number().int().positive().max(100_000_000),
    start_date: z.iso.date(),
    end_date: z.iso.date(),
    buyer_org_id: Id.nullish(),
  })
  .refine((o) => o.start_date <= o.end_date, { message: "end_date is before start_date", path: ["end_date"] });

export const Allocation = z
  .object({
    line_id: Id,
    period_start: z.iso.datetime({ offset: true }),
    period_end: z.iso.datetime({ offset: true }),
    machine_hours: z.number().positive().max(1e7),
  })
  .refine((a) => new Date(a.period_start) < new Date(a.period_end), {
    message: "period_end must be after period_start",
    path: ["period_end"],
  });

export const SetAllocations = z.object({ allocations: z.array(Allocation).min(1).max(500) });

export const Publish = z.object({ reason: z.string().trim().max(500).optional() });

export const SHARE_FIELDS = ["emissions", "energy_by_source", "breakdown", "data_quality", "emission_factors", "period", "factory",
  "warnings", "allocations"] as const;
export const Share = z.object({
  // the person (their account's email), or an organisation from before orders were shared by email
  buyer_email: z.string().trim().toLowerCase().pipe(z.email().max(254)).optional(),
  buyer_org_id: Id.optional(),
  action: z.enum(["grant", "revoke"]).default("grant"),
  // which passport fields this buyer sees (plan 3); default: everything except line allocations
  share_fields: z.array(z.enum(SHARE_FIELDS)).min(1).optional(),
}).refine((s) => !s.buyer_email !== !s.buyer_org_id, { message: "give buyer_email or buyer_org_id", path: ["buyer_email"] });

export const ListProduct = z.object({ listed: z.boolean() });

export const SubmitPassport = z.object({});
export const ReviewPassport = z
  .object({
    decision: z.enum(["approve", "reject"]),
    comment: z.string().trim().max(2000).optional(),
    cleared: z.array(z.object({ flag_id: Id, note: z.string().trim().min(3).max(1000) })).max(50).default([]),
  })
  .refine((v) => v.decision !== "reject" || (v.comment && v.comment.length >= 3), { message: "say why the passport is rejected", path: ["comment"] });

export type RegisterMeter = z.infer<typeof RegisterMeter>;
export type CreateOrder = z.infer<typeof CreateOrder>;
export type Allocation = z.infer<typeof Allocation>;
export type EmissionsQuery = z.infer<typeof EmissionsQuery>;

// ---------------------------------------------------------------------------
// Add-on phase B: scheduler, tariffs, flexible loads
// ---------------------------------------------------------------------------
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const TimeOfDay = z.string().regex(HHMM, "use HH:MM");
const Deadline = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d|24:00)$/, "use HH:MM (24:00 = end of day)");
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

export const ScheduleQuery = z.object({
  date: z.iso.date().optional(),
  limit: z.coerce.number().int().min(1).max(60).default(14),
});

export const BuildSchedule = z.object({
  date: z.iso.date().optional(),
  peak_weight: z.number().min(0).max(100).default(1),
});

export const DecideSchedule = z
  .object({ status: z.enum(["accepted", "rejected"]), reason: z.string().trim().max(500).optional() })
  .refine((v) => v.status !== "rejected" || (v.reason && v.reason.length >= 3), {
    message: "say why the plan is rejected",
    path: ["reason"],
  });

// A factory types its own rates, or picks a BERC template (template_id) and
// overrides only the fields it sets; unset fields come from the template.
export const TariffInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    template_id: Id.nullish(),
    peak_start: TimeOfDay.nullish(),
    peak_end: TimeOfDay.nullish(),
    peak_bdt_per_kwh: z.number().min(0).max(1000).nullish(),
    offpeak_bdt_per_kwh: z.number().min(0).max(1000).nullish(),
    demand_charge_bdt_per_kw: z.number().min(0).max(100000).nullish(),
    valid_from: z.iso.date().optional(),
  })
  .refine((t) => t.template_id || (t.peak_bdt_per_kwh != null && t.offpeak_bdt_per_kwh != null), {
    message: "enter the peak and off-peak rates, or pick a tariff template", path: ["peak_bdt_per_kwh"],
  })
  .refine((t) => !t.peak_start || !t.peak_end || t.peak_start !== t.peak_end, { message: "peak window is empty", path: ["peak_end"] });

export const ProductionMapping = z.object({
  date_column: z.string().min(1),
  line_column: z.string().min(1),
  pieces_column: z.string().min(1),
  machine_hours_column: z.string().min(1),
  shift_column: z.string().optional(),
  order_column: z.string().optional(),
  date_format: z.string().max(64).optional(),
});

const flexibleLoadFields = {
  name: z.string().trim().min(1).max(100),
  line_id: Id.nullish(),
  power_kw: z.number().positive().max(10000),
  duration_min: z.number().int().positive().max(1440).refine((m) => m % 15 === 0, "use multiples of 15 minutes"),
  earliest_start: TimeOfDay.default("00:00"),
  deadline: Deadline.default("24:00"),
  usual_start: TimeOfDay,
  machine_id: z.string().trim().max(100).nullish(),
  can_split: z.boolean().default(false),
  after_load_id: Id.nullish(),
  active: z.boolean().default(true),
};

export const FlexibleLoadInput = z
  .object(flexibleLoadFields)
  .refine((l) => minutes(l.deadline) > minutes(l.earliest_start), { message: "deadline must be after earliest start", path: ["deadline"] });

export const FlexibleLoadPatch = z.object(flexibleLoadFields).partial();

// ---------------------------------------------------------------------------
// Add-on phase C: compliance assistant
// ---------------------------------------------------------------------------
export const AskQuestion = z.object({
  question: z.string().trim().min(2).max(2000),
  thread_id: Id.optional(),
});

/** Knowledge-base topic tags; the same list as services/core/app/assistant/topics.py. */
export const KB_TOPICS = [
  "scope1", "scope2", "scope3", "product_footprint", "pef", "allocation", "dpp", "regulation",
  "electricity_factor", "fuel_factor", "tariff", "iso14064", "buyer_requirements",
] as const;

export const KbDocumentInput = z.object({
  title: z.string().trim().min(1).max(300),
  doc_type: z.enum(["standard", "regulation", "buyer_code", "internal"]).default("buyer_code"),
  language: z.enum(["en", "bn"]).default("en"),
  source_url: z.url({ protocol: /^https$/ }).optional(),
  url: z.url({ protocol: /^https$/ }).optional(),
  // plan 3: topic tags (services/core/app/assistant/topics.py) and the document's year
  topics: z.array(z.enum(KB_TOPICS)).max(6).optional(),
  year: z.coerce.number().int().min(1900).max(2100).optional(),
});

// ---------------------------------------------------------------------------
// Add-on phase E: interface language
// ---------------------------------------------------------------------------
export const UpdateProfile = z.object({ preferred_language: z.enum(["en", "bn"]) });

// Accounts (platform admins)
export const ACCOUNT_STATUSES = ["active", "restricted", "suspended", "banned"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];
export const AdminUsersQuery = z.object({
  search: z.string().trim().max(100).optional(),
  status: z.enum(ACCOUNT_STATUSES).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const ADMIN_SECURITY_EVENTS = ["LOGIN_FAILED", "LOGIN_BLOCKED", "STATUS_CHANGED", "GRANT_ADMIN", "REVOKE_ADMIN", "LOGIN_SUCCEEDED",
  "USER_REGISTERED", "USER_REGISTERED_GOOGLE", "GOOGLE_LINKED", "PASSWORD_RESET_REQUESTED", "PASSWORD_RESET", "INVITE_CLAIMED", "SIGNED_OUT_ALL",
  "MFA_ENABLED", "MFA_REMOVED"] as const;
export const AdminSecurityQuery = z.object({
  event: z.enum(ADMIN_SECURITY_EVENTS).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const SetAccountStatus = z.object({ status: z.enum(ACCOUNT_STATUSES), reason: z.string().trim().min(3).max(500) });

// Factories and their admins (platform admins)
const PersonEmail = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const TeamCreateFactory = z.object({ name: z.string().trim().min(1).max(200), city: z.string().trim().max(100).optional(), admin_email: PersonEmail });
export const TeamAddFactoryAdmin = z.object({ email: PersonEmail });

// Answering an invite of one's own
export const AnswerInvite = z.object({ accept: z.boolean() });
