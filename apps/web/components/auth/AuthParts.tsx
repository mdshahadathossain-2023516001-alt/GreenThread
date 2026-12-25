"use client";

import Link from "next/link";
import { useTranslation } from "react-i18next";
import { FOCUS } from "@/components/ui/styles";
import type { PasswordProblem } from "@/lib/auth-rules";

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

/** What a new password still needs, as one sentence for its field. */
export function usePasswordText() {
  const { t } = useTranslation("auth");
  return (problems: PasswordProblem[]): string | undefined => {
    if (!problems.length) return undefined;
    if (problems.includes("long")) return t("errors.password_long");
    return t("errors.password_needs", { list: problems.map((x) => t(`password_needs.${x}`)).join(", ") });
  };
}

/** A message above the form: an error is announced at once, a notice politely. */
export function AuthNotice({ tone = "info", children }: { tone?: "info" | "error"; children: React.ReactNode }) {
  return tone === "error"
    ? <p role="alert" className="rounded-card border border-edge-alert bg-tint-alert px-3 py-2 text-sm text-on-alert"><span aria-hidden="true">! </span>{children}</p>
    : <p role="status" className="rounded-card border border-edge-brand bg-tint-brand px-3 py-2 text-sm text-heading-2">{children}</p>;
}
