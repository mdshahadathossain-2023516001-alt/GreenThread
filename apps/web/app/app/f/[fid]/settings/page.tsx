"use client";

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useFactory } from "@/components/app/FactoryContext";
import { AiUsage } from "@/components/app/AiUsage";
import { InviteMember } from "@/components/app/InviteMember";
import { LoadError, Loading } from "@/components/app/Status";
import { Badge, Button, ConfirmDialog, DataTable, EmptyState, Tabs, useToast } from "@/components/ui";
import { FIELD, FIELD_BORDER } from "@/components/ui/styles";
import { send, useApi, useErrorText } from "@/lib/api-client";
import { useFormat } from "@/lib/format";

type Tariff = {
  id: string; name: string; peak_start: string; peak_end: string; peak_bdt_per_kwh: number; offpeak_bdt_per_kwh: number;
  demand_charge_bdt_per_kw: number; valid_from: string; active: boolean; template_id: string | null; template_name: string | null;
  own_peak_start: string | null; own_peak_end: string | null; own_peak_bdt_per_kwh: number | null;
  own_offpeak_bdt_per_kwh: number | null; own_demand_charge_bdt_per_kw: number | null;
};
type Template = {
  id: string; name: string; customer_class: string; peak_start: string; peak_end: string; peak_rate: number; offpeak_rate: number;
  demand_charge: number; effective_from: string; source_url: string | null; source_reference: string | null;
  class_code: string | null; voltage_level: string | null; flat_rate: number | null;
  demand_basis: "sanctioned_load" | "max_of_recorded_and_80pct_sanctioned";
};
type Load = {
  id: string; name: string; power_kw: number; duration_min: number; earliest_start: string; deadline: string; usual_start: string;
  machine_id: string | null; can_split: boolean; active: boolean;
};

// labels wrap their inputs here (the tariff form fills its values from templates); same look as <Input>
const input = `mt-1 ${FIELD} ${FIELD_BORDER.normal}`;
const hhmm = (v: string) => v.slice(0, 5);

export default function Settings() {
  const { t } = useTranslation("settings");
  const f = useFormat();
  const factory = useFactory();
  const base = `/api/v1/factories/${factory.id}`;
  const tariffs = useApi<{ data: Tariff[] }>(`${base}/tariffs`);
  const loads = useApi<{ data: Load[] }>(`${base}/flexible-loads`);
  const errorText = useErrorText();
  const toast = useToast();
  const [deleting, setDeleting] = useState<Load | null>(null);
  const editable = factory.canEnergy;
  const current = tariffs.data?.data.find((x) => x.active);
  const templates = useApi<{ data: Template[] }>("/api/v1/tariff-templates");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const chosenId = templateId ?? current?.template_id ?? "";
  const template = templates.data?.data.find((x) => x.id === chosenId) ?? null;

  async function run(fn: () => Promise<unknown>, ok: string) {
    try {
      await fn();
      toast(ok, "saved");
      tariffs.reload();
      loads.reload();
      return true;
    } catch (e) {
      toast(errorText(e), "error");
      return false;
    }
  }

  function saveTariff(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    // with a template, an empty field means "use the template's value"
    const numOrNull = (x: string) => (x === "" || x === undefined ? null : Number(x));
    const timeOrNull = (x: string) => (x ? x : null);
    run(() => send(`${base}/tariffs`, "POST", {
      name: v.name, template_id: v.template_id || null, peak_start: timeOrNull(v.peak_start), peak_end: timeOrNull(v.peak_end),
      peak_bdt_per_kwh: numOrNull(v.peak), offpeak_bdt_per_kwh: numOrNull(v.offpeak), demand_charge_bdt_per_kw: numOrNull(v.demand),
    }), t("tariff_saved"));
  }

  function addLoad(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const v = Object.fromEntries(new FormData(form)) as Record<string, string>;
    run(async () => {
      await send(`${base}/flexible-loads`, "POST", {
        name: v.name, power_kw: Number(v.power_kw), duration_min: Number(v.duration_min), usual_start: v.usual_start,
        earliest_start: v.earliest_start || "00:00", deadline: v.deadline || "24:00", machine_id: v.machine_id || null,
        can_split: v.can_split === "on",
      });
      form.reset();
    }, t("load_added"));
  }

  const tariffTab = (
      <section aria-label={t("tariff_title")} className="rounded-card border border-ink-200 bg-white p-4 sm:p-5">
        <h3 className="mb-1 text-base font-semibold text-ink-900">{t("tariff_title")}</h3>
        <p className="mb-4 text-sm text-ink-600">{t("tariff_help")}</p>
        {tariffs.error && <LoadError error={tariffs.error} onRetry={tariffs.reload} />}
        {tariffs.loading ? <Loading /> : (
          <form key={`${current?.id ?? "new"}-${chosenId}`} onSubmit={saveTariff} className="grid gap-3 sm:grid-cols-3">
            <fieldset disabled={!editable} className="contents">
              <label className="text-sm font-medium text-ink-800 sm:col-span-3">{t("template")}
                <select name="template_id" value={chosenId} onChange={(e) => setTemplateId(e.target.value)} className={input}>
                  <option value="">{t("no_template")}</option>
                  {(templates.data?.data ?? []).map((x) => (
                    <option key={x.id} value={x.id}>{x.name} · {x.customer_class} · {f.date(x.effective_from, { month: "short", year: "numeric" })}</option>
                  ))}
                </select>
                <span className="text-xs font-normal text-ink-500">
                  {templates.data && !templates.data.data.length ? t("no_templates_yet") : template ? (
                    <>
                      {t("template_hint")}{" "}
                      {template.source_url
                        ? <a href={template.source_url} target="_blank" rel="noopener noreferrer" className="underline">{t("tariff_order")}</a>
                        : template.source_reference}
                      {" · "}{t(`demand_basis.${template.demand_basis}`)}
                      {template.flat_rate != null && <>{" · "}{t("flat_rate", { rate: f.num(template.flat_rate, 2) })}</>}
                    </>
                  ) : null}
                </span>
              </label>
              <label className="text-sm font-medium text-ink-800 sm:col-span-3">{t("tariff_name")}
                <input name="name" required defaultValue={current?.name ?? template?.name ?? ""} className={input} />
              </label>
              {(() => {
                // with a template: own overrides only, the template value as the placeholder
                const own = template && current?.template_id === template.id;
                const val = (ownV: number | string | null | undefined, effV: number | string | undefined) =>
                  template ? (own ? ownV ?? "" : "") : effV ?? "";
                return (
                  <>
                    <label className="text-sm font-medium text-ink-800">{t("peak_start")}
                      <input name="peak_start" type="time" required={!template} placeholder={template ? hhmm(template.peak_start) : undefined}
                        defaultValue={hhmm(String(val(current?.own_peak_start, current?.peak_start ?? "17:00")))} className={input} />
                    </label>
                    <label className="text-sm font-medium text-ink-800">{t("peak_end")}
                      <input name="peak_end" type="time" required={!template} placeholder={template ? hhmm(template.peak_end) : undefined}
                        defaultValue={hhmm(String(val(current?.own_peak_end, current?.peak_end ?? "23:00")))} className={input} />
                    </label>
                    <span className="hidden sm:block" />
                    <label className="text-sm font-medium text-ink-800">{t("peak_rate")}
                      <input name="peak" type="number" step="0.01" min="0" required={!template} placeholder={template ? f.num(template.peak_rate, 2) : undefined}
                        defaultValue={val(current?.own_peak_bdt_per_kwh, current?.peak_bdt_per_kwh)} className={input} />
                    </label>
                    <label className="text-sm font-medium text-ink-800">{t("offpeak_rate")}
                      <input name="offpeak" type="number" step="0.01" min="0" required={!template} placeholder={template ? f.num(template.offpeak_rate, 2) : undefined}
                        defaultValue={val(current?.own_offpeak_bdt_per_kwh, current?.offpeak_bdt_per_kwh)} className={input} />
                    </label>
                    <label className="text-sm font-medium text-ink-800">{t("demand_charge")}
                      <input name="demand" type="number" step="0.01" min="0" placeholder={template ? f.num(template.demand_charge, 2) : undefined}
                        defaultValue={val(current?.own_demand_charge_bdt_per_kw, current?.demand_charge_bdt_per_kw ?? 0)} className={input} />
                    </label>
                  </>
                );
              })()}
              {template && <p className="text-xs text-ink-500 sm:col-span-3">{t("override_hint")}</p>}
              {editable && <div className="sm:col-span-3"><Button type="submit">{t("save_tariff")}</Button></div>}
            </fieldset>
          </form>
        )}
        {current && <p className="mt-2 text-xs text-ink-500">{t("active_since", { date: f.date(current.valid_from, { day: "numeric", month: "long", year: "numeric" }) })}</p>}
      </section>
  );

  const loadsTab = (
      <section aria-label={t("loads_title")} className="rounded-card border border-ink-200 bg-white p-4 sm:p-5">
        <h3 className="mb-1 text-base font-semibold text-ink-900">{t("loads_title")}</h3>
        <p className="mb-4 text-sm text-ink-600">{t("loads_help")}</p>
        {loads.error && <LoadError error={loads.error} onRetry={loads.reload} />}
        {(
          <DataTable
            caption={t("loads_title")}
            loading={loads.loading}
            rows={loads.data?.data ?? []}
            rowKey={(r) => r.id}
            empty={<EmptyState title={t("no_loads")} />}
            columns={[
              { key: "name", header: t("load_name"), render: (r) => r.name },
              { key: "kw", header: t("power"), numeric: true, render: (r) => f.num(r.power_kw, 1) },
              { key: "min", header: t("duration"), numeric: true, render: (r) => f.num(r.duration_min) },
              { key: "window", header: t("window"), render: (r) => `${f.clock(r.earliest_start)}–${f.clock(r.deadline)}` },
              { key: "usual", header: t("usual_start"), render: (r) => f.clock(r.usual_start) },
              { key: "machine", header: t("machine"), render: (r) => r.machine_id ?? "–" },
              { key: "flags", header: "", render: (r) => (
                <span className="flex gap-1">
                  {r.can_split && <Badge>{t("splittable")}</Badge>}
                  <Badge tone={r.active ? "good" : "neutral"}>{r.active ? t("active") : t("paused")}</Badge>
                </span>) },
              { key: "x", header: "", render: (r) => editable ? (
                <span className="flex gap-1">
                  <Button variant="ghost" className="min-h-9 px-2"
                    onClick={() => run(() => send(`/api/v1/flexible-loads/${r.id}`, "PATCH", { active: !r.active }), t("load_updated"))}>
                    {r.active ? t("pause") : t("resume")}
                  </Button>
                  <Button variant="ghost" className="min-h-9 px-2 text-alert-700 hover:bg-alert-50" onClick={() => setDeleting(r)}>
                    {t("delete")}
                  </Button>
                </span>) : null },
            ]}
          />
        )}
        {editable && (
          <form onSubmit={addLoad} className="mt-4 grid gap-3 border-t border-ink-100 pt-4 sm:grid-cols-4">
            <p className="text-sm font-semibold text-ink-800 sm:col-span-4">{t("add_load")}</p>
            <label className="text-sm font-medium text-ink-800 sm:col-span-2">{t("load_name")}
              <input name="name" required maxLength={100} className={input} />
            </label>
            <label className="text-sm font-medium text-ink-800">{t("power")}
              <input name="power_kw" type="number" step="0.1" min="0.1" required className={input} />
            </label>
            <label className="text-sm font-medium text-ink-800">{t("duration")}
              <input name="duration_min" type="number" step="15" min="15" max="1440" required defaultValue={60} className={input} />
            </label>
            <label className="text-sm font-medium text-ink-800">{t("usual_start")}
              <input name="usual_start" type="time" step="900" required className={input} />
            </label>
            <label className="text-sm font-medium text-ink-800">{t("earliest_start")}
              <input name="earliest_start" type="time" step="900" defaultValue="00:00" className={input} />
            </label>
            <label className="text-sm font-medium text-ink-800">{t("deadline")}
              <input name="deadline" type="time" step="900" className={input} />
              <span className="text-xs font-normal text-ink-500">{t("deadline_hint")}</span>
            </label>
            <label className="text-sm font-medium text-ink-800">{t("machine")}
              <input name="machine_id" maxLength={100} className={input} />
            </label>
            <label className="flex items-center gap-2 text-sm text-ink-800 sm:col-span-3">
              <input name="can_split" type="checkbox" className="size-4 accent-brand-700" /> {t("can_split")}
            </label>
            <div><Button type="submit">{t("add")}</Button></div>
          </form>
        )}
      </section>
  );

  const tabs = [
    { id: "tariff", label: t("tabs.tariff"), content: tariffTab },
    { id: "loads", label: t("tabs.loads"), content: loadsTab },
    ...(factory.isAdmin ? [{ id: "members", label: t("tabs.members"), content: (
      <section aria-label={t("members.title")} className="rounded-card border border-ink-200 bg-white p-4 sm:p-5">
        <h3 className="mb-1 text-base font-semibold text-ink-900">{t("members.title")}</h3>
        <InviteMember />
      </section>
    ) }] : []),
    ...(factory.isAdmin || factory.isCompliance ? [{ id: "ai", label: t("tabs.ai"), content: <AiUsage factoryId={factory.id} /> }] : []),
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="font-display text-h2 font-medium text-brand-900">{t("title")}</h2>
        {!editable && <p className="text-sm text-ink-600">{t("read_only")}</p>}
      </div>
      <Tabs label={t("tabs.label")} items={tabs} />
      <ConfirmDialog open={!!deleting} onClose={() => setDeleting(null)} destructive confirmLabel={t("delete")}
        title={deleting ? t("confirm_delete", { name: deleting.name }) : t("delete_load_title")} description={t("delete_load_body")}
        onConfirm={async () => { if (deleting && await run(() => send(`/api/v1/flexible-loads/${deleting.id}`, "DELETE"), t("load_deleted"))) setDeleting(null); }} />
    </div>
  );
}
