/** Content-Security-Policy for pages: only this site's scripts, the ones carrying this
 *  request's nonce, and Supabase. An injected script does not run. */
export function contentSecurityPolicy({ nonce, supabaseUrl, dev = false }: { nonce: string; supabaseUrl: string; dev?: boolean }): string {
  const supabase = new URL(supabaseUrl).origin;
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",   // style attributes: chart bars, motion
    `img-src 'self' data: blob: ${supabase}`,
    "font-src 'self'",
    `connect-src 'self' ${supabase} ${supabase.replace(/^http/, "ws")}${dev ? " ws:" : ""}`,
    `frame-src ${supabase}`,               // the uploaded bill beside its fields
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}
