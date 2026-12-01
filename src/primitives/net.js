// net primitive (PRD §8 row 4). Runs at step 3 on ANY action that carries a
// URL (action.url or action.args.url present), regardless of action.type —
// not just "fetch". Under rwx (§23.12/§23.13/§23.21), web calls are typed
// "fetch.get"/"fetch.post", "<vendor>.<operationId>", or a runtime spec-less
// "<host>.<METHOD> <path>" key; gating on a literal "fetch" type let all of
// those skip net entirely (fixed in 0.18.0 — see CHANGELOG). A plain
// {type:"fetch"} with no url at all is still a no-op (nothing to check).
// Domain allowlist + private-IP deny.

/**
 * True if `host` is a loopback/private/link-local IP literal, "localhost" or "*.localhost" (one trailing dot tolerated; IPv4 + IPv6 incl. mapped/compatible forms). Hostname string only, no DNS.
 * @param {string} host hostname or IP literal (IPv6 brackets tolerated)
 * @returns {boolean}
 */
function isPrivateIp(host) {
  if (!host) return false;
  let h = host.toLowerCase();
  // URL.hostname returns IPv6 literals wrapped in brackets ("[::1]"); strip
  // them so the IPv6 matchers below actually fire. Without this every IPv6
  // branch is dead code and denyPrivateIps is a no-op for IPv6.
  if (h.startsWith("[") && h.endsWith("]")) h = h.slice(1, -1);
  // Fully-qualified form: ONE trailing dot ("localhost.", "10.0.0.1.") names the same host.
  if (h.endsWith(".")) h = h.slice(0, -1);

  // RFC 6761: "localhost" and every "*.localhost" name is loopback.
  if (h === "localhost" || h.endsWith(".localhost")) return true;
  // IPv6 loopback (::1) and unspecified (::, routes to localhost)
  if (h === "::1" || h === "::") return true;

  // IPv4-mapped IPv6, dotted form (::ffff:127.0.0.1) — recurse on embedded v4
  let mapped = h.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  // IPv4-mapped IPv6, hex form (::ffff:7f00:1) — URL parser compresses the
  // embedded v4 to hex; decode the low 32 bits back to dotted form.
  mapped = h.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    return isPrivateIp(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  }
  // IPv4-compatible IPv6 (deprecated, ::a.b.c.d → ::hi:lo). The whole ::/96
  // block is non-public, so decode and classify the embedded v4. Note ::1/::
  // are handled above and won't reach here (no second hextet).
  mapped = h.match(/^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mapped) {
    const hi = parseInt(mapped[1], 16), lo = parseInt(mapped[2], 16);
    return isPrivateIp(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`);
  }

  // IPv6 unique local fc00::/7 (fc__ and fd__)
  if (/^f[cd][0-9a-f]*:/.test(h)) return true;
  // IPv6 link-local fe80::/10 + deprecated site-local fec0::/10 (fe8 through fef)
  if (/^fe[89a-f][0-9a-f]*:/.test(h)) return true;

  // IPv4 ranges
  const m = h.match(/^(\d+)\.(\d+)\./);
  if (!m) return false;
  const a = +m[1], b = +m[2];
  if (a === 0)   return true;              // 0.0.0.0/8 — incl. 0.0.0.0 (routes to localhost)
  if (a === 127) return true;              // loopback 127.0.0.0/8
  if (a === 10)  return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true; // link-local 169.254.0.0/16 — incl. cloud metadata 169.254.169.254
  return false;
}

// Accepts either flat (action.url) or nested (action.args.url) shapes so
// wireGate-style {type, args, _ctx} adapters compose without a translation
// layer. (v0.4.1, multis seam fix.)
/**
 * Step-3 deny for any action carrying a URL: invalid-URL deny, optional private-IP deny, optional domain allowlist.
 * Applies regardless of `action.type` — gated on the PRESENCE of `action.url`
 * or `action.args.url` (not null/undefined), not on any particular type
 * string. bareguard does not maintain a list of "fetch-like" types and does
 * not tie itself to any caller's key format (e.g. rwxmap's); the harness
 * contract is: put the URL you will actually fetch in `url` (or `args.url`).
 * A URL carried in any other field is not checked.
 * @param {object} action action being evaluated; URL read from action.url or action.args.url
 * @param {string} [action.type] action type (no-op only when no url is present at all)
 * @param {string} [action.url] target URL (flat shape)
 * @param {object} [action.args] nested-shape args
 * @param {object} [cfg] net config
 * @param {boolean} [cfg.denyPrivateIps] DEFAULT ON; only an explicit `false` turns it off. Deny private/loopback/link-local hosts.
 *   Hostname check, no DNS. Covers `localhost`, `*.localhost`, one trailing dot
 *   (`localhost.`), and private/loopback/link-local IP literals. A public name
 *   whose A/AAAA record points at a private address (a rebinding domain,
 *   `metadata.google.internal`) still passes; use a DNS-aware wall (e.g. barebox) for that. This
 *   is defense-in-depth, not an SSRF boundary; use `allowDomains` (a fail-closed
 *   allowlist) when egress must be bounded.
 * @param {string[]} [cfg.allowDomains] host must equal or be a subdomain of one of these. Unset (`undefined`/`null`) asks with rule `net.allowDomains.unset` (a deny when no humanChannel is wired); applies in rwx mode too. A SOLE `["*"]` opens any host on purpose (the private-host check still runs unless `denyPrivateIps:false`). `"*"` mixed with other entries denies `net.allowDomains.invalid`.
 * @returns {{outcome:string,severity:string,rule:string,reason:string}|null} deny/ask decision, or null if allowed/not applicable
 */
export function netCheck(action, cfg = {}) {
  const url = action.url ?? action.args?.url;
  // No url anywhere (incl. a plain {type:"fetch"} with none) → nothing to
  // check; net gates on url PRESENCE, never on action.type.
  if (url == null) return null;
  // A present-but-non-string url fails OPEN if waved through (the action
  // reaches the allowlist while the executor coerces it back to a fetchable
  // string). Deny anything that isn't a plain string.
  if (typeof url !== "string") {
    return { outcome: "deny", severity: "action", rule: "net.invalidUrl", reason: `url is not a string (type ${typeof url})` };
  }

  let host;
  try { host = new URL(url).hostname; }
  catch { return { outcome: "deny", severity: "action", rule: "net.invalidUrl", reason: `invalid URL: ${url}` }; }

  if (cfg.denyPrivateIps !== false && isPrivateIp(host)) {
    return { outcome: "deny", severity: "action", rule: "net.denyPrivateIps", reason: `private host: ${host}` };
  }

  if (cfg.allowDomains === undefined || cfg.allowDomains === null) {
    return { outcome: "askHuman", severity: "action", rule: "net.allowDomains.unset", reason: `net.allowDomains is not set; say which hosts may be reached (net.allowDomains: ["api.example.com"] or ["*"] to open the net)` };
  }
  // `cfg` is held by reference and can be swapped post-construction; a scope
  // rule the gate cannot evaluate must fail CLOSED, not throw mid-eval
  // (`.some` on a non-array) or silently no-op (a falsy non-array).
  if (!Array.isArray(cfg.allowDomains)) {
    return {
      outcome: "deny", severity: "action", rule: "net.allowDomains.invalid",
      reason: `net.allowDomains is not an array (type ${typeof cfg.allowDomains})`,
    };
  }
  if (cfg.allowDomains.includes("*")) {
    if (cfg.allowDomains.length !== 1) {
      return { outcome: "deny", severity: "action", rule: "net.allowDomains.invalid", reason: 'net.allowDomains "*" must be the only entry' };
    }
    return null;
  }
  const allowed = cfg.allowDomains.some(d => host === d || host.endsWith("." + d));
  if (!allowed) {
    return { outcome: "deny", severity: "action", rule: "net.allowDomains", reason: `host ${host} not in allowDomains` };
  }

  return null;
}

export { isPrivateIp };
