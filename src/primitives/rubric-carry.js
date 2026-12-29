// The `carriesAny` matcher (RULED #69), a LEAF module (it imports nothing): single-spaced phrases found on word edges in
// whitespace-collapsed text. One matcher for `carriesAny` / `carriesNone`, the formula op `containsPhrase`, `groundedLiterals` and
// the `cited` presence decide with `edges`, without an import cycle. Which FORM it is fed is the caller's: phrase checks lower and
// NFC (`foldCarry`); `cited`, and grounding of `equals` text and number words, compare characters as stored (no NFC).

const CARRY_WORD_CP = /^[\p{L}\p{M}\p{Nd}]$/u; // ONE code point at a time: a fixed class, never built from input
const isAsciiWord = (c) => (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57); // the ASCII members of [\p{L}\p{M}\p{Nd}]
function isCarryWordAt(t, i) {
  if (i < 0 || i >= t.length) return false;
  const c = t.charCodeAt(i);
  if (c < 128) return isAsciiWord(c); // hot path: no allocation
  return CARRY_WORD_CP.test(String.fromCodePoint(t.codePointAt(i)));
}
/** True when the code point ENDING at `e` (exclusive) is a word character; `e` = 0 is the text edge (not a word). */
function wordEndsAt(t, e) {
  if (e < 1) return false;
  const u = t.charCodeAt(e - 1);
  if (u < 128) return isAsciiWord(u);
  const low = u >= 0xdc00 && u <= 0xdfff && e >= 2 && t.charCodeAt(e - 2) >= 0xd800 && t.charCodeAt(e - 2) <= 0xdbff;
  return isCarryWordAt(t, low ? e - 2 : e - 1);
}
/**
 * RULED #69 amendment 3: collapse every whitespace run (the JS `\s` set, one UTF-16 unit per character, so a run never splits a
 * surrogate pair) to ONE ASCII space, in one native linear pass. The input is the lowered text (forgiving) or the raw text (strict).
 * WHY the word edges read the same on the collapsed text: (a) no `\s` character is a word character (`\p{L}\p{M}\p{Nd}`), so the
 * character before a match and the one after it are word or non-word identically whether it was a whole run or one space; (b) a
 * phrase holds no whitespace but single ASCII spaces (createRubric), so a phrase space matches exactly one collapsed space, which
 * is exactly "a run of 1+ whitespace" of the original; (c) the collapse is done AFTER `toLowerCase()`, never before: lowering
 * keeps every whitespace character whitespace and creates none (`İ` lowers to `i` + U+0307, both non-whitespace, a letter and a
 * combining mark), so the lowered text has the same runs as the raw one; (d) a run is made of BMP units only (no `\s` character is
 * astral), so collapsing never cuts or joins a surrogate pair, and `wordEndsAt` / `isCarryWordAt` still see whole code points.
 */
export const collapseWs = (s) => s.replace(/ \s+|[^\S ]\s*/g, " "); // a lone space is already collapsed: only a run that is not exactly " " is a match, so ordinary prose pays for no replacement

// NFC, so text that looks identical matches. String#normalize is quadratic on a long out-of-order run of combining marks, so a
// base character with more than 30 of them (Unicode's Stream-Safe number) is left exactly as written. One linear regex pass cuts
// the text at those runs; the rest is normalized apart.
const LONG_RUN = /(\P{M}?\p{M}{31,})/u;
/** NFC, except that a base character followed by more than 30 combining marks stays as written. */
export function nfcBounded(s) {
  if (s.length <= 30 || !LONG_RUN.test(s)) return s.normalize("NFC");
  return s.split(LONG_RUN).map((part, i) => (i % 2 ? part : part.normalize("NFC"))).join("");
}
/** The case-insensitive form of a text OR a phrase: lowered, then `nfcBounded`, then whitespace collapsed. */
export const foldCarry = (s) => collapseWs(nfcBounded(s.toLowerCase()));

/** KMP failure table of `p`: fail[k] = the length of the longest proper prefix of p[0..k] that is also its suffix. O(p.length). */
function carryFailure(p) {
  const fail = new Int32Array(p.length);
  for (let i = 1, k = 0; i < p.length; i++) {
    while (k > 0 && p.charCodeAt(i) !== p.charCodeAt(k)) k = fail[k - 1];
    if (p.charCodeAt(i) === p.charCodeAt(k)) k++;
    fail[i] = k;
  }
  return fail;
}

/**
 * Is the single-spaced `phrase` in the whitespace-collapsed `t` on word edges? `t` and `phrase` are in the SAME case and form. No RegExp
 * from signed input, and `t` is never re-read: KMP reads each text unit once (the pointer `k` rises by at most 1 per unit, and every
 * fall-back by `fail` lowers it, so at most 2n steps in all; while `k` is 0 a native one-unit `indexOf` skips ahead, forward only), then each full match costs one O(1) edge check (`wordEndsAt` before it,
 * `isCarryWordAt` after it, one code point each) and the scan continues from `fail[m - 1]`, so overlapping matches are all seen
 * (there are at most n). The first match with both edges is the answer. Cost O(n + c) per call, n = t.length, c = phrase.length.
 */
export function carriesOnEdges(t, phrase) {
  return carriesOnEdgesAt(t, phrase) !== -1;
}

/** `carriesOnEdges` with a position: the start offset in `t` of the FIRST on-edge match of `phrase`, or -1. The match is `phrase.length` units long. Same single linear scan. */
export function carriesOnEdgesAt(t, phrase) {
  const m = phrase.length;
  const fail = carryFailure(phrase);
  const first = phrase[0];
  const f0 = phrase.charCodeAt(0);
  for (let i = 0, k = 0; i < t.length; i++) {
    if (k === 0 && t.charCodeAt(i) !== f0) {
      // nothing is partially matched: jump to the next unit equal to the phrase's first one. A one-unit native search only moves
      // forward and reads each unit once, so the O(n + c) bound stands; it only makes the common non-matching text fast.
      i = t.indexOf(first, i);
      if (i === -1) return -1;
    }
    const u = t.charCodeAt(i);
    while (k > 0 && u !== phrase.charCodeAt(k)) k = fail[k - 1];
    if (u === phrase.charCodeAt(k)) k++;
    if (k === m) {
      if (!wordEndsAt(t, i + 1 - m) && !isCarryWordAt(t, i + 1)) return i + 1 - m;
      k = fail[m - 1];
    }
  }
  return -1;
}
