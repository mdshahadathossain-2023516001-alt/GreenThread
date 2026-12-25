import type { Metadata } from "next";
import dynamic from "next/dynamic";
import Link from "next/link";
import { I18nProvider } from "@/components/I18nProvider";
import { LanguageSwitcher } from "@/components/app/LanguageSwitcher";
import { HowItWorks } from "@/components/landing/HowItWorks";
import { SplitHeadline } from "@/components/landing/SplitHeadline";
import type { DiagramLabels } from "@/components/landing/ThreadDiagram";
import { ThreadLine } from "@/components/motion/ThreadLine";
import { ProvenanceTag } from "@/components/ui/ProvenanceTag";
import { Stepper } from "@/components/ui/Stepper";
import { SOURCE_TYPES } from "@/lib/figure";
import { getT } from "@/lib/i18n/server";
import { CHALLENGE, FACTS, TEAM, demoPassportSlug } from "@/lib/landing";
import { serverClient } from "@/lib/supabase-server";

// The hero drawing and its animation load as their own chunk, after the page's
// first paint; the server still renders the finished drawing in place.
const HeroScene = dynamic(() => import("@/components/landing/HeroScene"));

export async function generateMetadata(): Promise<Metadata> {
  const { t } = await getT("landing");
  return { title: { absolute: t("meta_title") }, description: t("hero.body") };
}

const btn = "inline-flex min-h-11 items-center justify-center rounded-card px-5 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white";

// GET /: the public landing page. Server-rendered in the viewer's language (the
// gt_lang cookie, set by the switcher in the footer); three client islands animate
// the headline, the hero drawing and the pinned "How it works".
export default async function Home() {
  const { t, locale } = await getT("landing");
  const { t: tc } = await getT("common");
  const { t: to } = await getT("orders");
  // The passport link is for signed-in people only. The passport page itself stays
  // public, because the QR code on a printed passport opens it without an account.
  const { data: { user } } = await (await serverClient()).auth.getUser();
  const slug = user ? demoPassportSlug() : null;
  const labels: DiagramLabels = {
    meter: t("scene.meter"), kwh: t("scene.kwh"), line_1: t("scene.line_1"), line_2: t("scene.line_2"), line_3: t("scene.line_3"),
    order: t("scene.order"), passport: t("scene.passport"), peak: t("scene.peak"), label: t("scene.label"),
  };
  const steps = (["monitor", "optimize", "trace", "report"] as const).map((k) => ({ key: k, title: t(`how.${k}.title`), body: t(`how.${k}.body`) }));

  return (
    <I18nProvider locale={locale}>
      <main className="light-only min-h-dvh bg-cotton text-ink-900">
        {/* Hero: ink surface with the woven grid, at least one full screen high */}
        <section aria-labelledby="hero-title" className="woven bg-brand-900 text-white">
          <div className="mx-auto flex min-h-dvh max-w-6xl flex-col px-4 sm:px-6">
            <nav className="flex items-center justify-between py-4">
              <span className="flex items-center gap-2 font-semibold">
                <span aria-hidden="true" className="inline-block size-5 rounded-full bg-brand-500 ring-2 ring-brand-100" />
                {tc("app_name")}
              </span>
              <Link href="/login" className="rounded-card px-3 py-2 text-sm font-medium text-brand-100 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
                {t("hero.cta_signin")}
              </Link>
            </nav>
            <div className="grid flex-1 content-center items-center gap-10 pb-16 pt-8 md:grid-cols-2 md:pb-24 md:pt-12">
              <div>
                <p className="ledger text-brand-100">{t("hero.ledger")}</p>
                <div id="hero-title">
                  <SplitHeadline text={t("hero.title")} className="mt-3 font-display text-display font-medium text-white" />
                </div>
                <p className="mt-5 max-w-xl text-lg text-brand-100">{t("hero.body")}</p>
                <div className="mt-8 flex flex-wrap gap-3">
                  {slug && (
                    <Link href={`/p/${slug}`} className={`${btn} bg-white text-brand-900 hover:bg-cotton-100`}>{t("hero.cta_passport")}</Link>
                  )}
                  <Link href="/login" className={`${btn} border border-brand-200 text-white hover:bg-brand-800`}>{t("hero.cta_signin")}</Link>
                </div>
              </div>
              <HeroScene labels={labels} />
            </div>
          </div>
        </section>

        {/* Problem strip: the proposal's figures, each with its source (hidden until supplied) */}
        {FACTS.length > 0 && (
          <section aria-labelledby="facts-title" className="border-b border-ink-200 bg-white">
            <div className="mx-auto max-w-6xl px-4 py-12 sm:px-6">
              <h2 id="facts-title" className="ledger text-ink-500">{t("facts.title")}</h2>
              <ul className="mt-6 grid gap-4 md:grid-cols-3">
                {FACTS.map((f) => (
                  <li key={f.label} className="rounded-card border border-ink-200 p-5">
                    <p className="font-display text-h1 font-medium tabular-nums text-brand-900">{f.value}</p>
                    <p className="mt-2 text-ink-700">{t(`facts.${f.label}`)}</p>
                    <p className="mt-3 text-xs text-ink-500">{t("facts.source")}: <a href={f.sourceUrl} className="underline hover:text-brand-700">{f.sourceName}</a></p>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        )}

        <HowItWorks ledger={t("how.ledger")} title={t("how.title")} steps={steps} labels={labels} />

        {/* Trust: the provenance styles, and the human approval before every passport */}
        <section aria-labelledby="trust-title" className="border-t border-ink-200 bg-white">
          <div className="mx-auto grid max-w-6xl gap-12 px-4 py-16 sm:px-6 md:grid-cols-2 md:py-24">
            <div>
              <p className="ledger text-ink-500">{t("trust.ledger")}</p>
              <h2 id="trust-title" className="mt-2 font-display text-h1 font-medium text-brand-900">{t("trust.title")}</h2>
              <p className="mt-4 max-w-xl text-ink-700">{t("trust.body")}</p>
              <ul className="mt-8 space-y-5">
                {SOURCE_TYPES.map((s) => (
                  <li key={s} className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1">
                    <ProvenanceTag source={s} label={tc(`provenance.${s}`)} />
                    <ThreadLine d="M 2 6 C 60 0, 120 12, 198 6" viewBox="0 0 200 12" provenance={s} onScroll className="h-3 w-full" />
                    <p className="col-span-2 text-sm text-ink-600 sm:col-span-1 sm:col-start-2">{t(`trust.${s}`)}</p>
                  </li>
                ))}
              </ul>
            </div>
            <div className="self-center rounded-card border border-ink-200 bg-cotton p-6">
              <h3 className="text-h3 font-semibold text-ink-900">{t("trust.approval_title")}</h3>
              <p className="mt-2 text-ink-700">{t("trust.approval_body")}</p>
              <div className="mt-6">
                <Stepper steps={[
                  { key: "draft", label: to("status.draft"), state: "done" },
                  { key: "in_review", label: to("status.in_review"), state: "done" },
                  { key: "approved", label: to("status.approved"), state: "done" },
                  { key: "published", label: to("status.published"), state: "done", verified: true },
                ]} />
              </div>
            </div>
          </div>
        </section>

        <footer className="woven bg-brand-900 text-brand-100">
          <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-10 sm:px-6 md:flex-row md:items-end md:justify-between">
            <div className="max-w-md">
              <p className="font-semibold text-white">{tc("app_name")}</p>
              <p className="mt-1 text-sm">{t("footer.tagline")}</p>
              {(TEAM || CHALLENGE) && <p className="mt-3 font-ledger text-xs">{[TEAM, CHALLENGE].filter(Boolean).join(" · ")}</p>}
            </div>
            <div className="flex flex-wrap items-center gap-4">
              {slug && <Link href={`/p/${slug}`} className="text-sm text-white underline-offset-4 hover:underline">{t("hero.cta_passport")}</Link>}
              <Link href="/login" className="text-sm text-white underline-offset-4 hover:underline">{t("hero.cta_signin")}</Link>
              <div className="rounded-card bg-white p-1" aria-label={t("footer.language")} role="group">
                <LanguageSwitcher saveToProfile={false} />
              </div>
            </div>
          </div>
        </footer>
      </main>
    </I18nProvider>
  );
}
