"use client";

import { createClient } from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Database } from "@greenthread/schema";
import { AuthNotice, usePasswordText } from "@/components/auth/AuthParts";
import { Badge, Button, Card, ConfirmDialog, Dialog, Input, useToast } from "@/components/ui";
import { authMessage, passwordProblems, type AuthMessage, type FieldError, type PasswordProblem } from "@/lib/auth-rules";
import { useFormat } from "@/lib/format";
import { passwordSignIn } from "@/lib/password-sign-in";
import { browserClient } from "@/lib/supabase-browser";

export type AuthEvent = { id: number; event: string; ip_prefix: string | null; created_at: string };
type Props = { email: string; methods: string[]; twoStep: boolean; events: AuthEvent[]; needsCode: boolean };

/** The signed-in person's own password, second step, devices and recent sign-ins. */
export function SecuritySettings({ email, methods, twoStep, events, needsCode }: Props) {
  const { t } = useTranslation("auth");
  const f = useFormat();
  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="font-display text-h2 font-medium text-heading">{t("security.title")}</h1>
        <p className="break-all text-sm text-muted">{email}</p>
      </div>
      {needsCode && !twoStep && <AuthNotice>{t("security.admin_needs_code")}</AuthNotice>}
      <TwoStep on={twoStep} />
      <Password email={email} hasPassword={methods.includes("email")} />
      <Card title={t("security.methods")}>
        <ul className="flex flex-wrap gap-2">
          {methods.map((m) => <li key={m}><Badge tone="good">{t(`security.method.${m}`, { defaultValue: m })}</Badge></li>)}
        </ul>
      </Card>
      <Devices />
      <Card title={t("security.recent")}>
        <p className="-mt-1 mb-3 text-sm text-muted">{t("security.recent_help")}</p>
        {events.length ? (
          <ul className="divide-y divide-line-soft">
            {events.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm">
                <span className="text-fg">{t(`events.${e.event}`)}</span>
                <span className="text-xs text-muted">{f.dateTime(e.created_at)}{e.ip_prefix && <> · <span className="font-ledger">{e.ip_prefix}</span></>}</span>
              </li>
            ))}
          </ul>
        ) : <p className="text-sm text-fg-3">{t("security.recent_none")}</p>}
      </Card>
    </div>
  );
}

function TwoStep({ on }: { on: boolean }) {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const toast = useToast();
  const [setup, setSetup] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [removing, setRemoving] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<AuthMessage | null>(null);
  const [busy, setBusy] = useState(false);

  async function start() {
    setBusy(true);
    const { mfa } = browserClient().auth;
    const { data: known } = await mfa.listFactors();
    // a set-up closed half way leaves an unfinished one behind
    await Promise.all((known?.all ?? []).filter((x) => x.status === "unverified").map((x) => mfa.unenroll({ factorId: x.id })));
    const { data, error } = await mfa.enroll({ factorType: "totp", issuer: "GreenThread" });
    setBusy(false);
    if (error) return toast(t(`errors.${authMessage(error)}`), "error");
    setCode("");
    setError(null);
    setSetup({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
  }

  async function finish(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await browserClient().auth.mfa.challengeAndVerify({ factorId: setup!.id, code: code.trim() });
    setBusy(false);
    if (error) return setError(authMessage(error));
    setSetup(null);
    toast(t("security.two_step_on"), "saved");
    router.refresh();
  }

  async function remove() {
    setBusy(true);
    const { auth } = browserClient();
    const { data } = await auth.mfa.listFactors();
    const results = await Promise.all((data?.all ?? []).map((x) => auth.mfa.unenroll({ factorId: x.id })));
    await auth.refreshSession();
    setBusy(false);
    setRemoving(false);
    const failed = results.find((r) => r.error)?.error;
    toast(failed ? t(`errors.${authMessage(failed)}`) : t("security.two_step_off"), failed ? "error" : "saved");
    router.refresh();
  }

  return (
    <Card title={t("security.two_step")} actions={on
      ? <Button variant="secondary" disabled={busy} onClick={() => setRemoving(true)}>{t("security.turn_off")}</Button>
      : <Button loading={busy && !setup} disabled={busy} onClick={start}>{t("security.set_up")}</Button>}>
      <Badge tone={on ? "good" : "neutral"}>{t(on ? "security.on" : "security.off")}</Badge>
      <p className="mt-3 text-sm text-muted">{t("security.two_step_help")}</p>
      <Dialog open={!!setup} onClose={() => setSetup(null)} title={t("security.set_up_title")}>
        {setup && (
          <form onSubmit={finish} className="space-y-4">
            <ol className="list-decimal space-y-1 pl-5 text-sm text-fg-2">
              <li>{t("security.step_app")}</li><li>{t("security.step_scan")}</li><li>{t("security.step_code")}</li>
            </ol>
            <img src={setup.qr} alt={t("security.qr_alt")} width={176} height={176} className="mx-auto rounded-card bg-white p-2" />
            <p className="break-all text-center text-xs text-muted">{t("security.secret")} <span className="font-ledger text-fg">{setup.secret}</span></p>
            {error && <AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice>}
            <Input label={t("two_step.code")} required inputMode="numeric" autoComplete="one-time-code" pattern="\s*[0-9]{6}\s*" maxLength={8}
              value={code} onChange={(e) => setCode(e.target.value)} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setSetup(null)}>{t("common:dialog.cancel")}</Button>
              <Button type="submit" loading={busy} disabled={busy || !code.trim()}>{t("security.finish")}</Button>
            </div>
          </form>
        )}
      </Dialog>
      <ConfirmDialog open={removing} onClose={() => setRemoving(false)} destructive busy={busy} title={t("security.turn_off_title")}
        description={t("security.turn_off_body")} confirmLabel={t("security.turn_off")} onConfirm={remove} />
    </Card>
  );
}

function Password({ email, hasPassword }: { email: string; hasPassword: boolean }) {
  const { t } = useTranslation("auth");
  const passwordText = usePasswordText();
  const router = useRouter();
  const toast = useToast();
  const empty = { current: "", password: "", again: "" };
  const [v, setV] = useState(empty);
  const [fields, setFields] = useState<{ password: PasswordProblem[]; again: FieldError | null }>({ password: [], again: null });
  const [error, setError] = useState<AuthMessage | "current_wrong" | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement>) => setV({ ...v, [k]: e.target.value });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const bad = { password: passwordProblems(v.password), again: v.password !== v.again ? "password_mismatch" as const : null };
    setFields(bad);
    setError(null);
    if (bad.password.length || bad.again) return;
    setBusy(true);
    let problem: typeof error = null;
    if (hasPassword) {
      // Whoever finds this device open must still know the password. A client of its own, so
      // the check does not replace this session.
      const check = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: "gt-password-check" } });
      problem = await passwordSignIn(check, email, v.current);
      if (problem === "failed" || problem === "wrong_password") problem = "current_wrong";
      if (!problem) await check.auth.signOut({ scope: "local" });
    }
    if (!problem) {
      const { error } = await browserClient().auth.updateUser({ password: v.password });   // Supabase signs the other devices out
      if (error) problem = authMessage(error);
    }
    setBusy(false);
    if (problem) return setError(problem);
    setV(empty);
    toast(t("security.password_changed"), "saved");
    router.refresh();
  }

  return (
    <Card title={t(hasPassword ? "security.password" : "security.password_set")}>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <p className="-mt-1 text-sm text-muted sm:col-span-2">{t("security.password_help")}</p>
        {error && <div className="sm:col-span-2"><AuthNotice tone="error">{t(`errors.${error}`)}</AuthNotice></div>}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        {hasPassword && <Input className="sm:col-span-2" label={t("security.current")} type="password" required autoComplete="current-password" value={v.current} onChange={set("current")} />}
        <Input label={t("reset.password")} type="password" required autoComplete="new-password" value={v.password} onChange={set("password")}
          hint={t("password_hint")} error={passwordText(fields.password)} />
        <Input label={t("reset.again")} type="password" required autoComplete="new-password" value={v.again} onChange={set("again")}
          error={fields.again ? t(`errors.${fields.again}`) : undefined} />
        <div className="sm:col-span-2"><Button type="submit" loading={busy} disabled={busy}>{t("reset.submit")}</Button></div>
      </form>
    </Card>
  );
}

function Devices() {
  const { t } = useTranslation("auth");
  const router = useRouter();
  const toast = useToast();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  async function out() {
    setBusy(true);
    const client = browserClient();
    const { error } = await client.rpc("sign_out_everywhere");
    if (error) {
      setBusy(false);
      setAsking(false);
      return toast(t("errors.sign_out_failed"), "error");
    }
    await client.auth.signOut({ scope: "local" });
    router.push("/login");
    router.refresh();
  }
  return (
    <Card title={t("security.devices")} actions={<Button variant="secondary" onClick={() => setAsking(true)}>{t("security.sign_out_all")}</Button>}>
      <p className="text-sm text-muted">{t("security.devices_help")}</p>
      <ConfirmDialog open={asking} onClose={() => setAsking(false)} busy={busy} title={t("security.sign_out_all")}
        description={t("security.sign_out_all_body")} confirmLabel={t("security.sign_out_all")} onConfirm={out} />
    </Card>
  );
}
