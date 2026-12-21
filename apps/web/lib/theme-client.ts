"use client";

import { useSyncExternalStore } from "react";
import { isTheme, THEME_COOKIE, type ThemeChoice } from "./theme";

/** Apply a choice now (no reload) and remember it for a year. */
export function setThemeChoice(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "system") {
    delete root.dataset.theme;
    document.cookie = `${THEME_COOKIE}=; path=/; max-age=0; samesite=lax`;
  } else {
    root.dataset.theme = choice;
    document.cookie = `${THEME_COOKIE}=${choice}; path=/; max-age=31536000; samesite=lax`;
  }
}

function subscribe(onChange: () => void): () => void {
  const mo = new MutationObserver(onChange);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => mo.disconnect();
}
function current(): ThemeChoice {
  const v = document.documentElement.dataset.theme;
  return isTheme(v) ? v : "system";
}

/** The person's current choice, kept in step with <html data-theme>. */
export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(subscribe, current, () => "system");
}
