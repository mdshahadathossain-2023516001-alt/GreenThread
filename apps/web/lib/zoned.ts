// Calendar days in a factory's own time zone, as the ISO timestamps the API expects.

/** Midnight at the start of `day` (YYYY-MM-DD) in `timeZone`, with its UTC offset,
 *  e.g. zonedMidnight("2026-11-12", "Asia/Dhaka") === "2026-11-12T00:00:00+06:00". */
export function zonedMidnight(day: string, timeZone: string): string {
  // the offset in force at that local midnight: look it up near that instant
  const probe = new Date(`${day}T12:00:00Z`);
  const name = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longOffset" }).formatToParts(probe)
    .find((p) => p.type === "timeZoneName")?.value ?? "GMT";
  const m = /GMT([+-]\d{2})(?::?(\d{2}))?/.exec(name);
  return `${day}T00:00:00${m ? `${m[1]}:${m[2] ?? "00"}` : "+00:00"}`;
}

/** The calendar day after `day` (YYYY-MM-DD). */
export function nextDay(day: string): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + 86400_000).toISOString().slice(0, 10);
}

/** The last day (YYYY-MM-DD) with access when access ends at the instant `until`. */
export function lastDay(until: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(new Date(until).getTime() - 1));
}
