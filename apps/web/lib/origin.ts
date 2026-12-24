/** A browser says which site a write comes from. Refuse the ones another site sends with
 *  this person's cookies. Scripts and other servers send no Origin and use a token. */
export function foreignOrigin(headers: Headers, site: string): boolean {
  const origin = headers.get("origin");
  if (origin === null) return false;
  if (!URL.canParse(origin)) return true;   // "null": a sandboxed or local page
  const { host } = new URL(origin);
  const own = (headers.get("x-forwarded-host") ?? headers.get("host"))?.split(",")[0].trim();
  return host !== own && !(URL.canParse(site) && origin === new URL(site).origin);
}
