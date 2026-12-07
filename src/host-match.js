// hostMatcher: exact-host and "*.domain" matching for a list of hosts (ruling #84).
// Pure, no deps. The match is a label-suffix walk over two Sets; no regex.

const HOST_PART = /^[a-z0-9_.-]+$/;

function refuse(i, why) {
  return new TypeError(`hostMatcher: patterns[${i}] ${why}`);
}

// Returns the validated domain part of a pattern, or throws naming the index.
function domainOf(p, i, wildcard) {
  const d = wildcard ? p.slice(2) : p;
  if (d === "") throw refuse(i, "has an empty host part");
  if (d.includes("*")) throw refuse(i, "may hold `*` only as a leading `*.`");
  if (!HOST_PART.test(d)) throw refuse(i, "may hold only a-z 0-9 - _ . (lowercase; no port, path, space or IPv6)");
  if (d.startsWith(".") || d.endsWith(".") || d.includes("..")) throw refuse(i, "has an empty label");
  return d;
}

/**
 * Compile a list of host patterns into a matcher. A pattern is an exact host
 * (`api.stripe.com`) or `*.` plus a domain (`*.paypal.com`).
 *
 * `*.stripe.com` matches `api.stripe.com` and `a.b.stripe.com` but NOT the bare
 * `stripe.com`; an exact `stripe.com` does NOT match `api.stripe.com`. This
 * differs from `net.allowDomains`, where `stripe.com` means the bare domain
 * plus its subdomains. An exact match beats a wildcard; among wildcards the
 * longest (most specific) suffix wins. `matchAny` is unchanged.
 * @param {string[]} patterns exact hosts and `*.domain` wildcards; only `a-z 0-9 - _ .` (lowercase, not folded); `[]` matches nothing; copied at construct, up to the first element that is not a string (that one refuses the whole list)
 * @returns {{ match: (host: string) => (string | null) }} frozen matcher; `match(host)` returns the matching pattern exactly as given, or `null`
 * @when You need an allow/deny test of a request host against a list of hosts with a wildcard-subdomain form, outside the gate (a harness proxy or a preview of a config). Pass `new URL(u).hostname` (already lowercase). Cost: compile is linear in the patterns; each `match` is linear in the host length (one scan of the host, then one lookup per label within the longest wildcard domain), no regex.
 * @category matching
 * @fails Throws `TypeError` at construct (message names the pattern index) for a non-array, a non-string element, an empty or malformed pattern, any `*` other than a leading `*.` (`api*.com`, `*stripe.com`, `a.*.com`, `*`, `*.`, `**.a.com`), uppercase, or a character outside `a-z 0-9 - _ .` (ports, `/`, spaces, `:`, IPv6); a hostile array (throwing getter, revoked Proxy) is a `TypeError` too. `match(host)` throws `TypeError` only on input that could be another spelling of a host: a non-string, an empty string, any `A-Z`, whitespace or control characters, a leading or trailing `.`, `..`, or `:` `/` `[` `]` (except a bracketed IPv6 literal such as `[::1]`, which returns `null` because no pattern can express it). Any other character just walks normally (`x*.stripe.com` is a subdomain of `stripe.com`).
 * @example
 * import { hostMatcher } from "bareguard";
 * const m = hostMatcher(["api.stripe.com", "*.paypal.com"]);
 * m.match("api.stripe.com"); // "api.stripe.com"
 * m.match("a.b.paypal.com"); // "*.paypal.com"
 * m.match("paypal.com"); // null
 */
export function hostMatcher(patterns) {
  const exact = new Set();
  const wild = new Map(); // domain -> pattern as given
  let maxWild = 0; // length of the longest wildcard domain
  let list;
  let bad = -1; // first non-string index: refused at once, not after reading the rest
  try {
    if (!Array.isArray(patterns)) throw new TypeError("not an array");
    const n = patterns.length;
    list = new Array(n);
    for (let i = 0; i < n; i++) {
      const p = patterns[i];
      if (typeof p !== "string") { bad = i; break; }
      list[i] = p;
    }
  } catch (e) {
    throw new TypeError("hostMatcher: patterns must be a readable array of strings");
  }
  if (bad >= 0) throw refuse(bad, "is not a string");
  for (let i = 0; i < list.length; i++) {
    const p = list[i];
    if (p.startsWith("*.")) {
      const d = domainOf(p, i, true);
      if (!wild.has(d)) wild.set(d, p);
      if (d.length > maxWild) maxWild = d.length;
    } else {
      domainOf(p, i, false);
      exact.add(p);
    }
  }

  function match(host) {
    if (typeof host !== "string") throw new TypeError("hostMatcher.match: host must be a string");
    if (host === "") throw new TypeError("hostMatcher.match: host is empty");
    // Hosts that could be another spelling of a pattern host are refused, not
    // silently unmatched (a deny list must not miss "API.stripe.com").
    for (let k = 0; k < host.length; k++) {
      const c = host.charCodeAt(k);
      if (c <= 0x20 || c === 0x7f) throw new TypeError("hostMatcher.match: host holds whitespace or a control character");
      if (c >= 0x41 && c <= 0x5a) throw new TypeError("hostMatcher.match: host holds an uppercase letter; lowercase it first");
    }
    if (host.charCodeAt(0) === 0x5b /* [ */ && host.charCodeAt(host.length - 1) === 0x5d /* ] */) {
      if (isIpv6Literal(host)) return null;
      throw new TypeError("hostMatcher.match: malformed bracketed host");
    }
    if (host.charCodeAt(0) === 0x2e || host.charCodeAt(host.length - 1) === 0x2e) {
      throw new TypeError("hostMatcher.match: host has a leading or trailing dot");
    }
    if (host.includes("..")) throw new TypeError("hostMatcher.match: host holds an empty label");
    if (host.includes(":") || host.includes("/") || host.includes("[") || host.includes("]")) {
      throw new TypeError("hostMatcher.match: host holds one of : / [ ]");
    }
    if (exact.has(host)) return host;
    // A suffix after a dot at index i has length L-i-1; longer than maxWild can never hit.
    let i = maxWild === 0 ? -1 : host.indexOf(".", Math.max(0, host.length - maxWild - 1));
    while (i !== -1) {
      const suffix = host.slice(i + 1);
      const hit = wild.get(suffix);
      if (hit !== undefined) return hit;
      i = host.indexOf(".", i + 1);
    }
    return null;
  }

  return Object.freeze({ match });
}

function isIpv6Literal(h) {
  const inner = h.slice(1, -1);
  return inner.length > 0 && inner.includes(":") && /^[0-9a-f:.]+$/.test(inner);
}
