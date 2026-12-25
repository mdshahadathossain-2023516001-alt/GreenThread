"use client";

import Link from "next/link";
import { FOCUS } from "@/components/ui/styles";
import { isAuthMessage, type AuthMessage } from "@/lib/auth-rules";

/** Heading of an account screen. */
export function AuthTitle({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div>
      <h1 className="font-display text-h2 font-medium text-heading">{title}</h1>
      {children && <p className="mt-1 text-sm text-muted">{children}</p>}
    </div>
  );
}

export function AuthLink({ href, children }: { href: string; children: React.ReactNode }) {
  return <Link href={href} className={`rounded-sm font-medium text-link underline underline-offset-4 hover:no-underline ${FOCUS}`}>{children}</Link>;
}

/** Sends one of the account forms to this site's own server. Returns what went wrong, or null:
 *  a message, and for mistakes in the fields the keys of their messages. */
export async function send(path: string, body: unknown): Promise<{ message: AuthMessage | null; fields: Record<string, string[]> } | null> {
  try {
    const res = await fetch(`/api/v1/auth/${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (res.ok) return null;
    const { error } = await res.json();
    if (error.code === "fields") return { message: null, fields: error.details };
    return { message: isAuthMessage(error.code) ? error.code : res.status >= 500 ? "offline" : "generic", fields: {} };
  } catch {
    return { message: "offline", fields: {} };
  }
}

/** A message above the form: an error is announced at once, a notice politely. */
export function AuthNotice({ tone = "info", children }: { tone?: "info" | "error"; children: React.ReactNode }) {
  return tone === "error"
    ? <p role="alert" className="rounded-card border border-edge-alert bg-tint-alert px-3 py-2 text-sm text-on-alert"><span aria-hidden="true">! </span>{children}</p>
    : <p role="status" className="rounded-card border border-edge-brand bg-tint-brand px-3 py-2 text-sm text-heading-2">{children}</p>;
}
