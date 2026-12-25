// What the account forms accept, once: the pages show it while someone types and the server
// checks it again (app/api/v1/auth). Supabase Auth enforces the password rules as well
// (password_requirements in supabase/config.toml; Authentication > Passwords when hosted).
// The messages are keys of locales/*/auth.json: field.<key>.
import * as z from "zod/mini";

export const PASSWORD_MIN = 8;
/** Supabase Auth refuses more than 72 bytes (the bcrypt limit), not characters: an English
 *  letter is 1 byte, a Bangla letter 3. A longer limit here would only fail later. */
export const PASSWORD_MAX_BYTES = 72;
export const NAME_MIN = 2;
export const NAME_MAX = 80;

const length = (s: string) => [...s].length;

/** Shown as the checklist, in this order. The symbols are exactly the ones Supabase accepts. */
export const PASSWORD_RULES = {
  length: (p: string) => length(p) >= PASSWORD_MIN,
  upper: (p: string) => /[A-Z]/.test(p),
  lower: (p: string) => /[a-z]/.test(p),
  digit: (p: string) => /[0-9]/.test(p),
  symbol: (p: string) => /[!@#$%^&*()_+\-=[\]{};'\\:"|<>?,./`~]/.test(p),
} as const;
export type PasswordRule = keyof typeof PASSWORD_RULES;
export const RULE_NAMES = Object.keys(PASSWORD_RULES) as PasswordRule[];
export type PasswordProblem = PasswordRule | "long";

export const newPassword = z.string().check(
  ...RULE_NAMES.map((k) => z.refine<string>(PASSWORD_RULES[k], { error: k })),
  z.refine((p: string) => new TextEncoder().encode(p).length <= PASSWORD_MAX_BYTES, { error: "long" }),
);

/** Signing in checks only the length: an older password may not meet today's rules. */
export const loginPassword = z.string().check(
  z.refine((p: string) => p !== "", { error: "password_empty", abort: true }),
  z.refine<string>(PASSWORD_RULES.length, { error: "password_length" }),
);

export const email = z.pipe(z.string().check(z.trim(), z.refine((e: string) => e !== "", { error: "email_empty", abort: true })), z.email({ error: "email_format" }));
export const personName = z.string().check(z.trim(), z.refine((n: string) => length(n) >= NAME_MIN && length(n) <= NAME_MAX, { error: "name" }));

/** Anything else that is sent, a role above all, is dropped here. */
export const signUpBody = z.object({ name: personName, email, password: newPassword });
export const newPasswordBody = z.object({ password: newPassword });

type Check = { safeParse: (v: unknown) => { success: boolean; error?: { issues: { message: string }[] } } };
/** The keys of every message a value earns, in order. */
export const problems = (schema: Check, value: unknown): string[] => schema.safeParse(value).error?.issues.map((i) => i.message) ?? [];
export const passwordProblems = (password: string) => problems(newPassword, password) as PasswordProblem[];

export type FieldProblem = "email_empty" | "email_format" | "password_empty" | "password_length" | "name";
export const fieldProblem = (schema: Check, value: string): FieldProblem | null => (problems(schema, value)[0] as FieldProblem) ?? null;
