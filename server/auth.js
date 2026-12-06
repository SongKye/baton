// Trust only direct local requests or identity headers from the local Tailscale proxy.
export function isLoopback(req) {
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress || '');
}

export function isLocal(req) {
  const proxied = Boolean(req.headers['x-forwarded-for'] || req.headers['tailscale-user-login'] || req.headers['x-forwarded-host'] || req.headers['x-forwarded-proto']);
  return isLoopback(req) && !proxied;
}

export function authorized(req, allowed = []) {
  if (!isLoopback(req)) return false;
  const login = String(req.headers['tailscale-user-login'] || '').toLowerCase();
  if (login) return !allowed.length || allowed.includes(login);
  return isLocal(req);
}

/**
 * Refuse what another website could make the browser send (#213). Only headers a page cannot set are trusted:
 * a page that rebinds its own domain to 127.0.0.1 (DNS rebinding) still sends its own Host, and a cross-site
 * request carries its own Origin. Through Tailscale serve the page is on the machine's *.ts.net name (Host may be
 * that name or 127.0.0.1, depending on the proxy). `extraHosts` are names the owner chose (BATON_HOST,
 * BATON_ALLOWED_HOSTS).
 */
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
/** The name part of a Host header or BATON_HOST: `[::1]:7400` → `::1`, `Me.ts.net:8443` → `me.ts.net`, bare `::1` stays. */
export function hostnameOf(h) {
  const s = String(h || '').trim().toLowerCase();
  const v6 = /^\[([^\]]*)\](?::\d+)?$/.exec(s);
  return (v6 ? v6[1] : s.split(':').length === 2 ? s.replace(/:\d+$/, '') : s).replace(/\.$/, '');
}
export function sameSiteHost(req, extraHosts = [], allowHost = null) {
  const host = hostnameOf(req.headers.host);
  if (!(LOCAL_HOSTS.has(host) || host.endsWith('.ts.net') || extraHosts.includes(host) || (allowHost && allowHost(host)))) return false;
  if (!req.headers.origin) return true; // same-origin GETs (page loads, event streams) send none
  let origin;
  try { origin = new URL(req.headers.origin); } catch { return false; } // includes "null" (sandboxed frames, file://)
  if (origin.host === req.headers.host) return true;
  return Boolean(req.headers['tailscale-user-login']) && origin.protocol === 'https:' && origin.hostname.endsWith('.ts.net');
}

/**
 * Requests that change something must say they are JSON. Another site can only send that content type after a
 * CORS preflight, which Baton never answers, so a plain form or `text/plain` post from elsewhere is refused (CSRF).
 */
const READ_ONLY = new Set(['GET', 'HEAD']);
export const jsonOrReadOnly = (req) => READ_ONLY.has(req.method) || /^application\/json\b/i.test(String(req.headers['content-type'] || ''));
