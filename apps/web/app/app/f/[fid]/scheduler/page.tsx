"use client";

import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScheduleChart, type ScheduleProfile } from "@/components/charts/ScheduleChart";
import { useFactory } from "@/components/app/FactoryContext";
import { JobTimeline } from "@/components/app/JobTimeline";
import { LoadError } from "@/components/app/Status";
import { AnimatedNumber } from "@/components/motion/AnimatedNumber";
import { Badge, Button, Card, DataTable, Dialog, EmptyState, Input, Skeleton, SkeletonGroup, StatTile, useToast } from "@/components/ui";
import { Field } from "@/components/ui/Field";
import { FIELD, FIELD_BORDER } from "@/components/ui/styles";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Job = { id: string; name: string; power_kw: number; start_at: string; end_at: string; usual_start_at: string | null; moved: boolean };
type Schedule = {
  id: string; date: string; status: "draft" | "accepted" | "rejected"; solver_status: string; reason: string | null;
  peak_kw_before: number; peak_kw_after: number; cost_bdt_before: number; cost_bdt_after: number;
  kg_co2e_before: number; kg_co2e_after: number; profile: ScheduleProfile & { infeasible_jobs?: string[] };
  decision_reason: string | null; savings_confirmed: boolean | null; actual_peak_kw: number | null; jobs: Job[];
};
type Resp = { data: Schedule[]; confirmed_savings: { days: number; cost_bdt: number; peak_kw_reduction_avg: number } };

function tomorrow(tz: string) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export default function Scheduler() {
  const { t, i18n } = useTranslation("scheduler");
  const f = useFormat();
  const factory = useFactory();
  const toast = useToast();
  const errorText = useErrorText();
  const [day, setDay] = useState(() => tomorrow(factory.timezone));
  const res = useApi<Resp>(`/api/v1/factories/${factory.id}/schedules?date=${day}`);
  const [busy, setBusy] = useState<null | "build" | "accept" | "reject">(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const plan = res.data?.data[0];
  // a reload of the same day keeps its plan on screen (skeletons only for another day),
  // so the timeline stays mounted and can animate the accept

  async function act(which: NonNullable<typeof busy>, fn: () => Promise<unknown>, ok: string) {
    setBusy(which);
    try {
      await fn();
      toast(ok, "saved");
      res.reload();
      return true;
    } catch (e) {
      toast(errorText(e), "error");
      return false;
    } finally {
      setBusy(null);
    }
  }
  const build = () => act("build", () => send(`/api/v1/factories/${factory.id}/schedules`, "POST", { date: day }), t("built_toast"));
  const accept = () => act("accept", () => send(`/api/v1/schedules/${plan!.id}`, "PATCH", { status: "accepted" }), t("accepted_toast"));
  const reject = async () => {
    if (await act("reject", () => send(`/api/v1/schedules/${plan!.id}`, "PATCH", { status: "rejected", reason: reason.trim() }), t("rejected_toast"))) {
      setRejecting(false);
      setReason("");
    }
  };

  const savedKw = plan ? plan.peak_kw_before - plan.peak_kw_after : 0;
  const savedBdt = plan ? plan.cost_bdt_before - plan.cost_bdt_after : 0;
  const jobs = useMemo(() => plan?.jobs ?? [], [plan]);
  // the server's reason is English; other languages get it translated by case
  const reasonText = !plan?.reason ? null : i18n.language === "en" ? plan.reason : [
    plan.solver_status === "infeasible" ? t("infeasible_detail", { jobs: (plan.profile.infeasible_jobs ?? []).join(", ") || "–" }) : null,
    /no tariff entered/.test(plan.reason) ? t("no_tariff_note") : null,
  ].filter(Boolean).join(" ");
  const statusTone = plan?.status === "accepted" ? "verified" : plan?.status === "rejected" ? "alert" : "warn";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="max-w-2xl">
          <h2 className="font-display text-h2 font-medium text-brand-900">{t("title")}</h2>
          <p className="text-sm text-ink-600">{t("subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Input label={t("day")} type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} className="w-44" />
          {factory.canEnergy && (!plan || plan.status === "draft") && (
            <Button variant="secondary" onClick={build} loading={busy === "build"} disabled={!!busy}>{plan ? t("rebuild") : t("build")}</Button>
          )}
        </div>
      </div>
      {res.error && <LoadError error={res.error} onRetry={res.reload} />}
      {res.loading && plan?.date !== day ? (
        <SkeletonGroup className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 w-full rounded-card" />)}</div>
          <Skeleton className="h-72 w-full rounded-card" />
        </SkeletonGroup>
      ) : !plan ? (
        <EmptyState title={t("no_plan")} body={factory.canEnergy ? t("no_plan_body") : t("no_plan_viewer")} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone}>{t(`status.${plan.status}`)}</Badge>
            {plan.solver_status === "infeasible" && <Badge tone="alert">{t("infeasible")}</Badge>}
            {plan.savings_confirmed === true && <Badge tone="good">{t("confirmed", { kw: f.num(plan.actual_peak_kw, 0) })}</Badge>}
            {plan.savings_confirmed === false && <Badge tone="warn">{t("not_confirmed", { kw: f.num(plan.actual_peak_kw, 0) })}</Badge>}
            {plan.status === "draft" && factory.canEnergy && (
              <span className="ml-auto flex gap-2">
                <Button onClick={accept} loading={busy === "accept"} disabled={!!busy || plan.solver_status === "infeasible"}>{t("accept")}</Button>
                <Button variant="danger" onClick={() => setRejecting(true)} disabled={!!busy}>{t("reject")}</Button>
              </span>
            )}
          </div>
          {reasonText && <p className="rounded-card border border-dashed border-ink-300 bg-white p-3 text-sm text-ink-700">{reasonText}</p>}
          {plan.decision_reason && <p className="text-sm text-ink-600">{t("decision_reason")}: {plan.decision_reason}</p>}
          {/* the kW reduction and the BDT saving are separate results, shown separately */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <StatTile label={t("peak_before")} unit={t("common:units.kW")} value={<AnimatedNumber value={plan.peak_kw_before} format={(v) => f.num(v, 0)} />} />
            <StatTile label={t("peak_after")} unit={t("common:units.kW")} tone={savedKw > 0 ? "good" : "default"}
              value={<AnimatedNumber value={plan.peak_kw_after} format={(v) => f.num(v, 0)} />} hint={savedKw > 0 ? t("lower_by", { kw: f.num(savedKw, 1) }) : undefined} />
            <StatTile label={t("cost_saving")} unit={t("common:units.BDT")} hint={t("per_day")} tone={savedBdt > 0 ? "good" : "default"}
              value={<AnimatedNumber value={savedBdt} format={(v) => f.num(v, 0)} />} />
            <StatTile label={t("co2e")} unit={t("common:units.kg_co2e")} hint={t("co2e_hint")} value={<AnimatedNumber value={plan.kg_co2e_after} format={(v) => f.num(v, 0)} />} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card><ScheduleChart profile={plan.profile} which="before" /></Card>
            <Card><ScheduleChart profile={plan.profile} which="after" /></Card>
          </div>
          <Card title={t("timeline.title")}>
            <JobTimeline key={plan.id} jobs={jobs} dayStart={plan.profile.start} peakWindow={plan.profile.peak_window} status={plan.status}
              peakBefore={plan.peak_kw_before} peakAfter={plan.peak_kw_after} />
          </Card>
          <Card title={plan.status === "accepted" ? t("line_view") : t("jobs")}>
            <DataTable
              caption={t("jobs")}
              rows={jobs}
              rowKey={(r) => r.id}
              columns={[
                { key: "name", header: t("job"), render: (r) => r.name },
                { key: "kw", header: t("common:units.kW"), numeric: true, render: (r) => f.num(r.power_kw, 0) },
                { key: "usual", header: t("usual_start"), render: (r) => f.time(r.usual_start_at) },
                { key: "start", header: t("planned"), render: (r) => `${f.time(r.start_at)}–${f.time(r.end_at)}` },
                { key: "moved", header: "", render: (r) => (r.moved ? <Badge tone="good">{t("moved")}</Badge> : <Badge>{t("unchanged")}</Badge>) },
              ]}
            />
          </Card>
        </>
      )}
      {res.data && res.data.confirmed_savings.days > 0 && (
        <p className="text-sm text-ink-600">
          {t("confirmed_total", { days: f.num(res.data.confirmed_savings.days), bdt: f.num(res.data.confirmed_savings.cost_bdt, 0) })}
        </p>
      )}
      <Dialog open={rejecting} onClose={() => setRejecting(false)} title={t("reject_title")}
        actions={<>
          <Button variant="secondary" onClick={() => setRejecting(false)} disabled={!!busy}>{t("common:dialog.cancel")}</Button>
          <Button variant="danger" onClick={reject} loading={busy === "reject"} disabled={reason.trim().length < 3}>{t("reject_confirm")}</Button>
        </>}>
        <Field label={t("reject_reason")}>
          {({ id, describedBy }) => (
            <textarea id={id} aria-describedby={describedBy} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus
              className={`${FIELD} ${FIELD_BORDER.normal}`} />
          )}
        </Field>
      </Dialog>
    </div>
  );
}
