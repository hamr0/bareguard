import test from "node:test";
import assert from "node:assert/strict";
import { hostMatcher } from "../src/index.js";

const throwsAt = (patterns, i) =>
  assert.throws(() => hostMatcher(patterns), (e) => e instanceof TypeError && e.message.includes(`patterns[${i}]`));

test("refused pattern forms throw a TypeError naming the index", () => {
  const bad = [
    "api*.com", "*stripe.com", "a.*.com", "*", "*.", "**.a.com", "*.*.a.com", "",
    "API.stripe.com", "*.Stripe.com", "a.com:443", "a.com/x", "a b.com", "a.com ", "[::1]", "a..com",
    ".a.com", "a.com.", "*..a.com", "*.a.com.", "*.a..com", "a!b.com", "é.com",
  ];
  for (const b of bad) throwsAt(["ok.com", b], 1);
});

test("non-array and non-string elements throw TypeError", () => {
  for (const v of [undefined, null, "a.com", 5, {}, new Set(["a.com"])]) {
    assert.throws(() => hostMatcher(v), TypeError);
  }
  for (const el of [5, null, undefined, {}, ["a.com"]]) throwsAt(["a.com", el], 1);
});

test("[] matches nothing; duplicates allowed", () => {
  assert.equal(hostMatcher([]).match("a.com"), null);
  const m = hostMatcher(["a.com", "a.com", "*.b.com", "*.b.com"]);
  assert.equal(m.match("a.com"), "a.com");
  assert.equal(m.match("x.b.com"), "*.b.com");
});

test("valid forms: ip, underscore, digits, *.com", () => {
  const m = hostMatcher(["1.2.3.4", "_dmarc.a.com", "*.com", "x-y.z9.io"]);
  assert.equal(m.match("1.2.3.4"), "1.2.3.4");
  assert.equal(m.match("_dmarc.a.com"), "_dmarc.a.com");
  assert.equal(m.match("x-y.z9.io"), "x-y.z9.io");
  assert.equal(m.match("a.com"), "*.com");
});

test("array is copied at construct", () => {
  const arr = ["a.com"];
  const m = hostMatcher(arr);
  arr[0] = "b.com"; arr.push("c.com");
  assert.equal(m.match("a.com"), "a.com");
  assert.equal(m.match("b.com"), null);
  assert.equal(m.match("c.com"), null);
});

test("result is frozen", () => {
  const m = hostMatcher(["a.com"]);
  assert.ok(Object.isFrozen(m));
  assert.throws(() => { "use strict"; m.match = () => "x"; }, TypeError);
  assert.equal(m.match("a.com"), "a.com");
});

test("hostile patterns input throws TypeError", () => {
  const getter = ["a.com"];
  Object.defineProperty(getter, 0, { get() { throw new Error("boom"); } });
  assert.throws(() => hostMatcher(getter), TypeError);
  const { proxy, revoke } = Proxy.revocable([], {});
  revoke();
  assert.throws(() => hostMatcher(proxy), TypeError);
  const lenBomb = new Proxy(["a.com"], { get(t, k) { if (k === "length") throw new Error("x"); return t[k]; } });
  assert.throws(() => hostMatcher(lenBomb), TypeError);
});

test("wildcard semantics", () => {
  const m = hostMatcher(["*.stripe.com"]);
  assert.equal(m.match("api.stripe.com"), "*.stripe.com");
  assert.equal(m.match("a.b.stripe.com"), "*.stripe.com");
  assert.equal(m.match("stripe.com"), null);
  assert.equal(m.match("evilstripe.com"), null);
  assert.equal(m.match("stripe.com.evil.io"), null);
  const e = hostMatcher(["stripe.com"]);
  assert.equal(e.match("stripe.com"), "stripe.com");
  assert.equal(e.match("api.stripe.com"), null);
});

test("exact beats wildcard regardless of order", () => {
  assert.equal(hostMatcher(["*.stripe.com", "api.stripe.com"]).match("api.stripe.com"), "api.stripe.com");
  assert.equal(hostMatcher(["api.stripe.com", "*.stripe.com"]).match("api.stripe.com"), "api.stripe.com");
});

test("longest wildcard suffix wins regardless of order", () => {
  for (const p of [["*.com", "*.stripe.com"], ["*.stripe.com", "*.com"]]) {
    const m = hostMatcher(p);
    assert.equal(m.match("a.stripe.com"), "*.stripe.com");
    assert.equal(m.match("a.other.com"), "*.com");
  }
  const m = hostMatcher(["*.b.c.com", "*.c.com"]);
  assert.equal(m.match("x.y.b.c.com"), "*.b.c.com");
});

test("*.com vs com", () => {
  assert.equal(hostMatcher(["*.com"]).match("com"), null);
  assert.equal(hostMatcher(["com"]).match("a.com"), null);
});

test("match throws on host spellings", () => {
  const m = hostMatcher(["*.stripe.com", "a.com"]);
  const bad = [
    5, null, undefined, {}, "", "API.stripe.com", "a.Com", "a b.com", " a.com", "a.com ", "a\t.com", "a\n.com",
    "a\x00.com", "a\x7f.com", ".a.com", "a.com.", "a..com", "a.com:443", "a.com/x", "a[.com", "a].com",
    "[x]", "[]", "[::1", "::1]", "[::G]", "[abc]", "[::1]x", "x[::1]", "[FE80::1]",
  ];
  for (const h of bad) assert.throws(() => m.match(h), TypeError, JSON.stringify(h));
});

test("bracketed IPv6 literal returns null", () => {
  const m = hostMatcher(["*.com", "a.com"]);
  assert.equal(m.match("[::1]"), null);
  assert.equal(m.match("[::ffff:102:304]"), null);
  assert.equal(m.match("[::ffff:1.2.3.4]"), null);
});

test("other characters walk normally", () => {
  const m = hostMatcher(["*.stripe.com"]);
  assert.equal(m.match("x*.stripe.com"), "*.stripe.com");
  assert.equal(m.match("a!b.com"), null);
  assert.equal(hostMatcher(["*.com"]).match("a!b.com"), "*.com");
  assert.equal(m.match("é.stripe.com"), "*.stripe.com");
});

test("suffix window boundary (distinct inputs)", () => {
  const d = "stripe.com"; // M = 10
  const m = hostMatcher(["*." + d]);
  // dot exactly at index L-M-1: suffix is exactly d
  assert.equal(m.match("x." + d), "*." + d);
  assert.equal(m.match("longer-label." + d), "*." + d);
  assert.equal(m.match("a.b.c.d.e." + d), "*." + d);
  // dot at L-M-2: suffix is "<one char>" + d, so not d, and nothing else matches
  assert.equal(m.match("x.ystripe.com"), null);
  assert.equal(m.match("q.zstripe.com"), null);
  // the dot just inside the window (suffix one char shorter than d) must not match
  assert.equal(m.match("xstripe.com"), null);
  assert.equal(m.match("a.tripe.com"), null);
  // many dots before the window
  assert.equal(m.match("a.".repeat(50) + "evil.com"), null);
  assert.equal(m.match("a.".repeat(51) + "b." + d), "*." + d);
  assert.equal(m.match("b.".repeat(7) + "evilstripe.com"), null);
});

test("longest-first order holds inside the window", () => {
  const m = hostMatcher(["*.c.com", "*.b.c.com"]);
  assert.equal(m.match("z.y.x.b.c.com"), "*.b.c.com");
  assert.equal(m.match("z.y.x.w.c.com"), "*.c.com");
  assert.equal(m.match("z.y.x.w.d.com"), null);
});

test("no wildcards: many-dot host gives the exact hit or null", () => {
  const m = hostMatcher(["a.b.com", "x.com"]);
  assert.equal(m.match("q.".repeat(200) + "x.com"), null);
  assert.equal(m.match("a.b.com"), "a.b.com");
  assert.equal(m.match("x.com"), "x.com");
  assert.equal(m.match("w.x.com"), null);
});

test("differential against a naive reference", () => {
  const alpha = ["a", "b", "c"];
  let seed = 12345;
  const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const dom = (max) => {
    const n = 1 + rnd(max);
    return Array.from({ length: n }, () => alpha[rnd(3)]).join(".");
  };
  const ref = (pats, host) => {
    if (pats.includes(host)) return host;
    let best = null;
    for (const p of pats) {
      if (!p.startsWith("*.")) continue;
      const d = p.slice(2);
      if (host.endsWith("." + d) && (best === null || d.length > best.length - 2)) best = p;
    }
    return best;
  };
  let hits = 0;
  for (let t = 0; t < 4000; t++) {
    const pats = [];
    const np = rnd(6);
    for (let k = 0; k < np; k++) pats.push(rnd(2) ? dom(3) : "*." + dom(3));
    const m = hostMatcher(pats);
    for (let q = 0; q < 5; q++) {
      const h = rnd(3) === 0 ? dom(5) : dom(5) + "." + dom(12);
      const want = ref(pats, h);
      if (want !== null) hits++;
      assert.equal(m.match(h), want, JSON.stringify({ pats, h }));
    }
  }
  assert.ok(hits > 1000);
});

test("first non-string is refused at once; the first failure in index order wins", () => {
  // sparse hole reads as undefined
  throwsAt(["a.com", , "b.com"], 1); // eslint-disable-line no-sparse-arrays
  // non-string BEFORE an unreadable element: the index message, not "readable"
  const early = ["a.com", 5, "b.com"];
  Object.defineProperty(early, 2, { get() { throw new Error("boom"); } });
  throwsAt(early, 1);
  // unreadable element BEFORE a non-string: the readable-array message
  const late = ["a.com", "b.com", 5];
  Object.defineProperty(late, 1, { get() { throw new Error("boom"); } });
  assert.throws(() => hostMatcher(late), /patterns must be a readable array of strings/);
  // a huge sparse array fails at index 0 without copying the rest: count the element reads (work, not time)
  const reads = [];
  const sparse = new Proxy(new Array(2 ** 27), { get(t, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) reads.push(k); return Reflect.get(t, k, r); } });
  throwsAt(sparse, 0);
  assert.deepEqual(reads, ["0"]);
});
