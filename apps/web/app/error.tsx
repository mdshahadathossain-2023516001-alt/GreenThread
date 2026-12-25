"use client";

import { useEffect, useState } from "react";
import en from "@/locales/en/common.json";
import bn from "@/locales/bn/common.json";

/** Shown when a page itself fails. It may replace the layout that carries the
 *  translations, so it reads its few texts directly, in the language of <html>. */
export default function PageError({ error }: { error: Error & { digest?: string } }) {
  const [d, setD] = useState<typeof en>(en);
  useEffect(() => { if (document.documentElement.lang === "bn") setD(bn as typeof en); }, []);
  const text = d.page_error;
  // stopOnFault (lib/http.ts) puts the kind of fault before the reference
  const [, kind, reference] = /^([a-z_]+)\.(\w+)/.exec(error.digest ?? "") ?? [null, "", error.digest];
  const reason = (d.errors as Record<string, string>)[kind];
  return (
    <main className="flex min-h-dvh items-center bg-canvas px-4 text-fg">
      <div role="alert" className="mx-auto max-w-md">
        <h1 className="font-display text-h1 font-medium text-heading">{text.title}</h1>
        <p className="mt-3 text-fg-3">{reason ?? text.body}</p>
        {reference && <p className="mt-3 text-sm text-muted">{text.reference} <span className="font-ledger">{reference}</span></p>}
        <button type="button" onClick={() => window.location.reload()} className="mt-6 font-medium text-link underline underline-offset-4 hover:text-heading-2">{text.retry}</button>
      </div>
    </main>
  );
}
