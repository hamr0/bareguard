---
type: reference
title: bareguard — Product Requirements Document (PRD)
status: stable
sources: [docs/archive/bareguard-prd.md]
---

# bareguard — Product Requirements Document (PRD)

> A one-dependency, local-first **runtime policy library** for autonomous agents: it
> gates what an agent *does* — and whether its work is done — with deterministic
> checks only. This PRD is the single
> authority for **all of bareguard**, organized as **two parts**:
>
> - **Part 1 — Core bareguard (the shipped library).** The `Gate`, the thirteen
>   primitives, the complete-mediation architecture, the 6-step eval order, the audit
>   and budget specs, the public API, the NO-GO list, the release/migration history,
>   and the future-feature candidates. This is what ships on npm today.
> - **Part 2 — The harness (Axis A/B; floor + harness).** The design frame the a2a
>   experiment forced into focus: gate-the-action (**Axis A** ≈ Part 1, sharpened) +
>   reconcile-the-return (**Axis B**, the one genuinely new surface), the
>   floor-vs-harness authorship split, the POC graduation gates (E1–E6), and the
>   litectx integration bench. More conceptual and faster-moving than Part 1.
>
> **Owner:** hamr0 · **Language:** Node.js (ESM, Node 22 LTS+); ships `.d.ts`
> generated from JSDoc. **One production dep:** `proper-lockfile`.
> **Implementation status:** released on npm through 0.16.0; pre-1.0 on a deliberate
> HOLD (Part 1 §19). **Supersedes** the separate `harness-prd.md` (folded in as
> Part 2, 2026-06-23) and the v0.1–v0.6 PRD lineage.
>
> **Single source of truth.** This PRD is the one authority for both parts. Companion
> docs are subordinate, never competing authorities:
>
> | Doc | Role |
> |---|---|
> | **`bareguard-prd.md`** (this) | the authority — both parts: primitives, architecture, eval order, audit/budget, releases, and the harness design |
> | [`harness-research.md`](../wiki/harness-research.md) | the evidentiary base (Part I problem space · Part II a2a intent-drift experiment · Part III identity & the gate) — referenced, not duplicated |
> | [`harness-cookbook.md`](../wiki/harness-cookbook.md) | operator-vetted capability bundles (the Part 2 §5.2 recipe tier) |
> | [`usage-guide.md`](../wiki/usage-guide.md), [`../../bareguard.context.md`](../../bareguard.context.md) | human / LLM wiring guides |
> | `harness-code-mode/` | the POC seam + E1–E6 gates (never shipped; Part 2 §9) |
> | `.claude/stash/*`, `CLAUDE.md` | session history / doctrine — never source of truth |
>
> When this PRD and a companion disagree, **this PRD wins**; fix the companion.
>
> **Reading the two parts.** Each part keeps its own section numbering. **Within a
> part, a bare "§N" means *that part's* section N; cross-part references are written
> "Part 1 §N" / "Part 2 §N".** (The two parts were authored as two PRDs and merged
> 2026-06-23 into this one authority; the seam is the part boundary, not a content cut
> — every decision, POC finding, and validation from both is preserved.)
>
> Status legend (used throughout Part 2): **LOCKED** (settled in design),
> **PROPOSED** (stated, not settled), **OPEN** (unresolved), **DEFERRED** (gated on a
> real external signal).

(bareguard-prd.md:1-46)

## Where the rest lives

This page carries Part 1 (Core bareguard) §§0–16 and §18. The rest of the authority
lives in sibling pages:

- [Releases & roadmap](../wiki/releases-roadmap.md) — Part 1 §19 (release/migration history, the 1.0 HOLD + SemVer surface, future-feature candidates), §20 POC retrospective, §21 success criteria for v1.0.0
- [Design governance](../wiki/design-governance.md) — Part 1 §17 NO-GO list, §22 decisions log, Appendix C (the test for any new primitive), Appendix E (evaluating adopter feedback)
- [Harness design](../wiki/harness-design.md) — Part 2 §0–5, §7, §11–12 (build state, locked spine, the two axes, floor, harness, mapping onto primitives incl. `bash.classify`, bounds, relationships)
- [Axis B](../wiki/axis-b.md) — Part 2 §6 return reconciliation, §8 / 8.1 / 8.2 (`gate.annotate` build spec)
- [POC validation](../wiki/poc-validation.md) — Part 2 §9 POC plan + graduation gates (E1–E6), 9.3 litectx integration bench, §10 open questions
- [Relationships](../wiki/relationships.md) — Part 1 Appendix A (other agent-tooling layers), Appendix B (inside the bare suite), Appendix D (v0.1.1 file layout)
- [Harness research](../wiki/harness-research.md) — the evidentiary base

The full pre-split original is archived at `../archive/bareguard-prd.md`.

---

## 0. TL;DR

- **What:** `bareguard` is the policy layer an agent runner imports. Every tool call
  traverses `gate.check(action)`; every result hits `gate.record(action, result)`.
  One gate, one audit log, one budget ledger, thirteen primitives. Small enough to
  read in an afternoon.
- **The one boundary:** it constrains **actions against the world**, never **words
  the model produces** (Part 1 §6). bareguard may measure declared, deterministic
  properties of an output; it never interprets meaning. Content/toxicity/PII is
  somebody else's layer.
- **Part 1 (core, shipped):** start at §1–§2 for the summary, §8 for the primitive
  table, §9 for the load-bearing 6-step eval order, §10 for the API, §17 for the
  NO-GO list, §19 for the release history + the 1.0 HOLD.
- **Part 2 (the harness, design):** start at §0/§3 for the two-axis frame. Axis A is
  Part 1 sharpened (**built & released**); Axis B (`gate.annotate`, §8.2) is the one
  genuinely new surface (**built & released — 0.7.0**); the floor is user-authored and the
  agent never re-authors it (the security boundary). §9 is the POC evidence.

(bareguard-prd.md:49-64)

---

# Part 1 — Core bareguard (the policy library)

> **For future Claude (implementation note):** This part is the single
> source of truth for the core bareguard library. §3/§4 say what bareguard IS / IS
> NOT. §8 is the 12 primitives table with halt-vs-action severity. §9 is
> the architecture and the 6-step evaluation order — that order is
> load-bearing, implement it exactly. §10 is the public API including
> `humanChannel`. §12 is the audit format. §17 is the NO-GO list — point
> at it instead of reopening discussions. §22 is the decisions log; do not
> re-litigate items there unless the user explicitly asks.

(bareguard-prd.md:69-76)

---

## 1. One-line summary

`bareguard` is a one-dep, local-first runtime policy library for autonomous
agents. It gates what the agent *does* — and whether its work is done — with deterministic checks only. (bareguard-prd.md:82-83)

## 2. Two-paragraph summary

bareguard is the policy layer that bareagent (and any other agent runner)
imports. Every tool call traverses `gate.check(action)`; every result hits
`gate.record(action, result)`. There is one gate, one audit log, one budget
ledger, and thirteen primitives — bash, budget, fs, net, limits, approval,
tools, secrets, audit, defer-rate, spawn-rate, content, flags. Each primitive is
~30–180 LOC, composable through the single gate. The library is small enough
that you can read the whole thing in an afternoon and understand exactly what
your agent is allowed to do. (bareguard-prd.md:87-94)

bareguard ships with safe defaults — destructive verbs (delete, drop, revoke,
truncate) trigger ask-human prompts via a single `humanChannel` callback;
explicit dangers (DROP TABLE, rm -rf /) are denied outright. Multi-agent runs
share one budget file (locked via `proper-lockfile`) and one audit JSONL
file (atomic via POSIX `O_APPEND`); audit lines include `parent_run_id` and
`spawn_depth` so a family of agents reconstructs into one timeline with grep.
Run-level limit exhaustion (budget, maxTurns) escalates to the human via the
registered `humanChannel`; never bubbles silently to the LLM. (bareguard-prd.md:96-103)

## 3. What bareguard IS

- A **policy library** — a single `Gate` class with three call sites:
  `gate.redact()`, `gate.check()`, `gate.record()`. Plus convenience methods
  `gate.run()`, `gate.allows()`, `gate.haltContext()`, `gate.terminate()`,
  `gate.raiseCap()`. (bareguard-prd.md:107-110)
- An **action-side guard** — it enforces what the agent does to the world
  (bash commands, fs writes, network calls, MCP invocations, child spawns,
  budget consumption). (bareguard-prd.md:111-113)
- The **single source of truth** for runtime policy decisions in any agent
  runner that uses it. No duplicate policy in the runner, the tools, or
  anywhere else. (bareguard-prd.md:114-116)
- A **structured audit producer** — every gated event is one JSONL line.
  One file across the agent family. The audit log IS the canonical cost
  record (the shared budget file is a derived live counter for cross-process
  speed). (bareguard-prd.md:117-120)
- A **library**. There is no `bareguard serve`, no daemon mode, no network
  endpoint. It runs in-process with the agent runner. (bareguard-prd.md:121-122)

## 4. What bareguard is NOT

- **NOT a content guardrail.** It does not check toxicity, PII, factuality,
  schema, persona, tone, topic blocklists, or hallucinations. That's
  `guardrails-ai`'s job, or a system prompt's job. The action vs content line
  is the single most important boundary — see §6. (bareguard-prd.md:126-129)
- **NOT a sandbox.** It prevents an action from being called; it does not
  contain the action's effects. Containment is Docker, gVisor, Firecracker,
  or OS perms — a different layer. (bareguard-prd.md:130-132)
- **NOT an identity / authn / authz layer.** It sees actions, not principals.
  Per-user policy is the caller's concern (pass a different `Gate` instance
  per user). (bareguard-prd.md:133-135)
- **NOT an external-API rate limiter.** Rate-limiting Stripe or OpenAI is
  the API's job or a separate library's. bareguard rate-limits internal
  actions like `defer` and `spawn` because those are budget vectors. (bareguard-prd.md:136-138)
- **NOT a scheduler.** It does not wake up, fire deferred actions, or run
  cron. It only validates actions when asked. (bareguard-prd.md:139-140)
- **NOT a hosted service.** No SaaS, no telemetry, no phone-home. JSONL to
  a file or a callback; what users do downstream is their problem. (bareguard-prd.md:141-142)
- **NOT a framework.** No plugin system, no hooks, no DSL, no YAML schema,
  no class hierarchies. The 12 primitives are functions; the gate is a
  class with ~10 methods. That's the whole API. (bareguard-prd.md:143-145)
- **NOT MCP-aware.** It glob-matches strings. The `mcp:server/tool` naming
  convention is a *user-facing convention*, not parsing logic in bareguard. (bareguard-prd.md:146-147)
- **NOT a long-running process.** It exits when the agent runner exits. (bareguard-prd.md:148)

## 5. Why this exists

Two adjacent things already exist and neither solves this:

- **`guardrails-ai`** is content validation for LLM apps — toxic-language,
  regex match, schema validation, PII detection. It checks what the model
  *says*. Useful, but a different problem.
- **bareagent v0.x** previously shipped bash allowlist, token budget, gov
  layer (per-tool allow/deny/ask) as built-ins. That coupled them to one
  runner. bareguard extracts that policy layer so any runner can use it,
  and policy doesn't drift across the suite.

(bareguard-prd.md:152-160)

The gap is a small, runner-agnostic library focused entirely on the *action
side* of the agent loop, with first-class support for multi-agent (siblings
sharing budget), deferred work (rate-limited `defer()`), and MCP governance
through generic name-and-pattern matching. That's bareguard. (bareguard-prd.md:162-165)

## 6. Core thesis: action vs content

**Action-bounding, not content-shaping.** The single test for any candidate
primitive:

> Does it constrain an action against the world (or against a sibling
> process), or constrain words the model produces?

If the latter, refuse — that's a system prompt's job, or `guardrails-ai`'s.
This rule keeps bareguard small forever.

**Amendment (RULED 2026-10-06, rubric):** bareguard may measure declared, deterministic
properties of an output; it never interprets meaning. bareguard never runs an LLM; it
checks deterministic facts against declared, enumerated rules. A word count, a heading
that must be present, a quote that must appear in a frozen source: measured, never
understood. Toxicity, tone, correctness and PII stay out. Spec: `rubric-prd.md` §2. (bareguard-prd.md:169-176)

| Layer                  | Concern                                  | Owner                |
| ---------------------- | ----------------------------------------- | -------------------- |
| System prompt          | What the model should be like            | The user's prompt    |
| `guardrails-ai`        | What the model is *allowed to say*       | guardrails-ai        |
| **bareguard**          | **What the agent is *allowed to do***    | **this library**     |
| Sandbox (Docker, etc.) | What the action can *affect*             | OS-level tooling     |
| OS perms / SELinux     | What the process can *touch*             | OS                   |

Five layers. bareguard owns exactly one. Everything else is somebody else's
library or somebody else's problem. (bareguard-prd.md:178-187)

## 7. Positioning

|              | guardrails-ai                      | bareguard                                  |
| ------------ | ------------------------------------ | -------------------------------------------- |
| Concern      | Content (what the model says)      | Actions (what the agent does)              |
| Examples     | Toxicity, PII, schema, regex       | Bash, fs, net, tokens, cost, spawn, defer  |
| Multi-agent  | N/A                                 | Shared budget, depth caps, parent stitching|
| MCP gov      | N/A                                 | Glob-match `mcp:server/tool`; pattern args |
| Shape        | Framework + Hub + optional server  | Library, one file per primitive            |
| Deps         | Many                                | One (`proper-lockfile`)                    |
| Deployment   | npm/pip + config + sometimes server| `import`                                    |

**They compose, they don't compete.** A user wrapping a chatbot uses
`guardrails-ai`. A user building a coding agent uses bareguard. A user doing
both imports both. (bareguard-prd.md:191-203)

### 7.1 Prior art: Tenuo (IDEA, parked 2026-12-07)

Source: https://github.com/tenuo-ai/tenuo (README read 2026-12-07; the docs site was not read). Apache-2.0. Rust core, Python and TypeScript SDKs. It runs in-process as `@guard` or at a boundary (MCP server, gateway, sidecar); Tenuo Cloud is optional.

Mechanism: a signed "warrant" lists allowed tools, argument constraints (11 types, such as Range and Pattern), the holder's public key and an expiry. The holder signs each call, and it is verified offline against a trusted root key plus local revocation state. Delegation can only narrow ("Subtractive Delegation"). Signed human approval is optional. Its README warns that an in-process guard alone does not isolate an untrusted agent.

Overlap with bareguard: Axis A tool gating, argument limits, human ask, and rwx delegation, which also only attenuates. Per its README, Tenuo has no budgets and no check of agent output ("the check never asks the model"), which is the rubric's half.

The idea worth keeping is the SIGNED, portable, attenuating grant. bareguard's grant comes from gate config in one process, and rwx clamping is not signed. A signed grant would matter only if a grant must cross a process or machine boundary, for example a parent harness handing a child on another host a verifiable, narrower grant.

Status: IDEA, parked. No live caller asks for it ("No live caller = no build"). Revisit only when a real harness needs cross-process grants. bareguard takes no dependency on Tenuo.

### 7.2 Attenuating grant chain (IDEA, parked 2026-12-07)

Source: hamr, 2026-12-07. Prior art: Biscuit, UCAN, macaroons, and Tenuo (§7.1).

The idea: in rwx mode a child agent's grant must be a subset of its parent's on every axis. Letters shrink. Targets (paths, hosts, branches) are equal or narrower, for example `feat/ui` inside `feat/*`. Caps (budget, depth, expiry) are no more than the parent has LEFT. Each grant record carries its parent grant's hash, so the audit log can prove afterwards what each agent held. Signatures are needed only if grants cross machines, and the gate signs, never the agent.

Already shipped: letters only shrink, because `gate.clampRwxLetters()` (§23.9) runs in the parent's gate at spawn. `limits.maxDepth` and `limits.maxChildren` cap depth and child count. Every audit line carries `parent_run_id` and `spawn_depth`. Children share the parent's budget file, so the pool can never exceed what the parent has left (there are no per-child sub-budgets).

Already parked on purpose: a hash-chained audit log (`docs/product/non-roadmap.md`, row "Hash-chain tamper-evidence"; `docs/wiki/releases-roadmap.md`, "Future features", "Tamper-evident audit"), since the multi-writer lock-free log cannot carry a global chain without a per-emit lock. Signed grants: §7.1.

The one real gap: targets inside the parent's. bareguard does not compare a child gate's `fs` scopes, `net.allowDomains` or other target config against the parent's; the harness builds the child gate. If ever built, normalise targets before comparing (`feat/../main`, symlinks, wildcard hosts). Attenuation limits power, not intent.

Status: IDEA, parked. No live caller asks for it ("No live caller = no build"). Revisit when a real harness (barebox, bareloop, fwdloop) needs a child's targets checked against its parent's.

## 8. The thirteen primitives

Each is one file, ~30–180 LOC, composes through the single gate. **Severity
column** classifies what happens when the primitive fires (see §11 for the
halt-vs-action distinction). (bareguard-prd.md:207-209)

| #  | Primitive            | Severity | What it checks                                                                                                          |
| -- | --------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| 1  | **bash**             | action   | Command allowlist / denyPatterns when `action.type === "bash"`. With `allow` set, commands containing shell metacharacters (`;` `\|` `&` `$` backtick `()` `<>` newline) are denied (rule `bash.allow.shellMeta`) — a prefix allowlist can't bound a chain/pipe/substitution; use `content.denyPatterns` for chaining-aware screening. A prefix matches only on a word boundary (space or tab, not any Unicode whitespace) — `allow: ["git status"]` admits `"git status"` and `"git status -s"` but not `"git statuses-are-fine"`, and `allow: ["ls"]` does not admit `"ls /etc"` (NBSP) — unless the configured prefix already ends in a space/tab, which carries its own boundary. An empty-string or whitespace-only `bash.allow` element is invalid config (0.19.1, BREAKING), not a wildcard — it throws at `Gate` construction, or denies `bash.allow.invalid` at runtime for a direct call/post-construction `cfg` swap; scoped to `bash.allow` only, since `""` is comparatively inert for the other string-array keys. Reads `action.cmd`, falling back to `action.args.cmd` / `action.args.command` so wireGate-style `{type, args, _ctx}` adapters compose without translation. A present-but-non-string `cmd` is denied (`bash.invalidCmd`, v0.5) — closes a type-confusion fail-open. |
| 2  | **budget**           | **halt** | Tokens, cost USD, request count, with hard kill. Shared across sibling processes via backing file + `proper-lockfile`. The backing file is written **atomically** (temp file + `rename`, v0.5.1) so a racing reader never observes a truncated/empty file. |
| 3  | **fs**               | action   | **Deny-by-default (v0.19, BREAKING):** `readScope`/`writeScope` are separate; unset or `[]` denies every action of that kind, no crossover either direction. `deny` is an optional extra layer inside whatever the scopes already allow. Entries accept absolute paths or `~`/`~/x` (expanded once via `os.homedir()` at construct; `~user`/relative/empty/non-string throw). Agent paths are never canonicalized — missing (both `action.path`/`action.args.path` absent or `null`), non-string/empty/`~`-prefixed/relative all deny outright via one rule, `fs.invalidPath` (the reason string says which). Paths are lexically normalized (`.`/`..` collapsed, backslashes folded to `/` first) AND, since v0.19, **symlink/realpath-resolved on by default, no opt-out**: the checked path and every scope/deny root are realpath'd fresh on every call (nearest-existing-ancestor + tail for a not-yet-created path/root — never a lexical-only fallback, never cached; root-aware on Windows too — a drive letter or UNC share, not just `/`, terminates the walk). A symlink escape, a dangling symlink anywhere on the walk, or an ELOOP cycle denies. **Scope roots themselves must not be symlinks (0.19.2, BREAKING security fix):** a `readScope`/`writeScope` entry that is a symlink, dangling, or has a symlink in any path component throws at `Gate` construct (operator lists the real resolved path); every check re-verifies all roots of the relevant scope and denies `fs.readScope.symlinkRoot`/`fs.writeScope.symlinkRoot` if one has become a symlink (direct `fsCheck()` calls too) — a symlinked root used to be realpath'd, silently moving the scope to the link's target. The re-verification is check-time only: a root swapped between an allowed `check()` and the harness's actual write is not caught — closing that window (e.g. `openat`/`O_NOFOLLOW`, or writing in a dir the agent can't modify) is the harness's job. Nonexistent (non-symlink) roots unchanged; `fs.deny` roots exempt (a moved deny root only narrows). macOS: `os.tmpdir()`, `/tmp`, `/etc` are symlinks — use `realpathSync`. A malformed `fs.deny`/`readScope`/`writeScope` config (bad shape or element) denies via the matching released `fs.<key>.invalid` rule. Reads `action.path` / `action.args.path`. Costs ~100–150µs/check for an existing target with one shallow (depth ~4) scope root, ~300–360µs at root depth ~13, ~550–650µs with 20 roots (measured, machine-dependent, N=5000, single-threaded Linux dev box; pre-0.19.2 it was ~75–150 / ~230–300 / ~75–100µs). Cost grows with scope roots × path depth: every check lstat-walks every component of every root in the relevant scope, uncached by design so a swap is caught. (Up from ~1–2µs pre-0.19's lexical-only check; the ~75–80µs not-yet-created figure predates 0.19.2 and is unre-measured — see CHANGELOG.) |
| 4  | **net**              | action   | Egress domain allowlist; deny private IP ranges — covers IPv4 (incl. `127/8`, `10/8`, `172.16/12`, `192.168/16`, link-local `169.254/16` / cloud metadata, `0.0.0.0/8`), IPv6 (loopback/ULA/link-local, bracket-stripped) and IPv4-mapped IPv6. Hostname-based, **pre-DNS-resolution** (no DNS-rebinding defense — defense-in-depth, not an SSRF boundary; use `allowDomains` to bound egress). Reads `action.url` / `action.args.url`; a present-but-non-string url is denied (`net.invalidUrl`, v0.5). |
| 5  | **limits**           | mixed    | `maxTurns` (**halt**, ticks on every `gate.record`), `maxToolRounds` (**halt**, ticks only on non-`"llm"` records — v0.4.2), `maxChildren` (action), `maxDepth` (action), `timeoutSeconds` (**halt**, v0.2). |
| 6  | **approval**         | n/a      | Routes ask events to the runner's `humanChannel` callback. No callback storage in v0.6. |
| 7  | **tools**            | action   | Tool name allowlist / denylist (glob-matched) + per-tool `denyArgPatterns` (regex over args). Allowlist is **scope-only** — does NOT silence asks. **`action.tool` (v0.19)**, agreed with bare-agent: an optional identity separate from `action.type`. Allow-side lookups (allowlist, `denyArgPatterns`' key, the rwx tools-map row) use `action.tool ?? action.type`; deny-side checks (`denylist`, `denyArgPatterns`) match on EITHER key, so `tool` can only widen deny surface. An invalid `tool` (present, not a non-empty string) denies fail-closed; `tool: null` is treated as absent. |
| 8  | **secrets**          | n/a      | Redaction of `action` / `result` / `reason` on every audit line at write time — eval runs on the *unredacted* action so matching is never weakened; redaction is non-mutating (the caller's object is untouched). Three layers: **key-aware** (BG-1, **default-on**) blanks a field by *name* → `[REDACTED:key=<name>]` (narrow default `apiKey`/`api_key`/`authorization` + value patterns `Bearer …`/`sk-…`; extend via `secrets.keys`, disable via `secrets.redactKeys:false`); **env-var** values → `[REDACTED:VAR_NAME]`; **pattern** matches → `[REDACTED:pattern=<short prefix>...]` (both opt-in via `secrets.envVars`/`secrets.patterns`, v0.4.5). `redact()` also exported for ad-hoc use. |
| 9  | **audit**            | n/a      | Append-only JSONL of every gated decision. **One file per agent family** via POSIX `O_APPEND` atomicity (Windows uses a lock fallback with a concurrency limit, see the audit section below). Includes `parent_run_id` and `spawn_depth` for multi-agent stitching. |
| 10 | **defer-rate**       | action   | _(v0.2)_ Caps `defer()` calls per minute. Re-validates the deferred action's gate decision on emit AND on fire (defense in depth). |
| 11 | **spawn-rate**       | action   | _(v0.2)_ Caps `spawn()` calls per minute and per parent's lifetime. Composed with `limits.maxChildren` and `limits.maxDepth`. |
| 12 | **content**          | mixed    | Pattern-matches over `JSON.stringify(action)`. `denyPatterns` block (action). `askPatterns` escalate to human (action). Generic mechanism that catches dangerous *shapes* across all tools. **Safe defaults shipped (§11).** |
| 13 | **flags**            | mixed    | _(0.6 / litectx seam — baresuite-litectx-prd §5B)_ Gates on a named action **field's value** read directly (`action.provenance`, `action.injectionRisk`), never `JSON.stringify` — the structured complement to `content`. Config `{ <field>: { <value>: "deny" \| "ask" } }`. Deny arm at step 2b, ask arm at step 4b, **both before the allowlist** (floor supremacy). Restricts only (never grants); absent/unmapped field = no-op. Lets a memory adopter pass a structured verdict (source label + optional `injectionRisk`) without encoding it as matchable text; bareguard renders the deny/ask, the content judgment stays the adopter's (the §6 line). Generic — **no `memory.*` type recognition** (the floor is already type-generic). Because `type` is itself a field, `flags: { type: { bash: "ask" } }` yields **blanket per-action-type confirmation** — ask the human before *every* `bash`, even an allowlisted one — so one `humanChannel` owns confirmation instead of a separate per-tool approval channel. |

(bareguard-prd.md:211-225)

**Why `content` makes MCP gov work without MCP-specific code:** content patterns
run over the serialized action JSON, so the tool name AND every argument value
are in the haystack. A `bash` call with `cmd: "rm -rf /"` and an
`mcp:db.tool/query` call with `sql: "DROP TABLE users"` are both caught by the
same regex, regardless of which tool was invoked. (bareguard-prd.md:227-231)

## 9. Architecture: one gate, complete mediation

```
agent decides action
   ↓
secrets.redact(action)              ← before anything sees it
   ↓
gate.check(action) → calls humanChannel internally on ask/halt;
                     returns terminal { outcome: "allow"|"deny", severity, rule, reason }
   ↓ (if allow)
execute(action)                     ← caller's runner does this
   ↓
gate.record(action, result)          ← appends audit, updates shared budget
   ↓
result back to agent
```

**Hard rules** (bareguard-prd.md:250-266):

- Every action traverses exactly one gate. No bypass paths.
- Tools never self-check. The bash tool runs the command, period. If it
  was called, gate already said yes.
- Agent never bypasses. Even scratchpad writes go through `fs` → gate.
- Gate is pure-ish: takes action + state, returns decision. The recorder
  side has audit + budget effects.
- One config object. One audit log per family. One budget ledger (the
  audit log is canonical; the budget file is a derived live counter).
- For multi-agent: parent and all children share the budget file via
  `proper-lockfile` AND share the audit file via `O_APPEND` (no lock).
- **`gate.check` and `gate.record` MUST be called serially per `Gate`
  instance.** Concurrent calls produce undefined `seq` ordering. Multiple
  Gate instances (parent + child processes) MAY run concurrently.

This is the security principle of **complete mediation**.

### 9.1 The 6-step evaluation order (load-bearing)

`gate.check(action)` runs through these checks in this exact order. **First
match wins** for terminal outcomes. The order is `deny > ask > scope >
default`. (bareguard-prd.md:270-272)

```
PRE-EVAL (cross-cutting, all halt severity if triggered):
  P-1. safeAction(action)           ← normalize to own-props-only (null-proto +
                                      null-proto args); no inherited field off a
                                      polluted Object.prototype can flip a
                                      decision. run() also executes this copy so
                                      decision == execution (no TOCTOU).
  P0. secrets.redact(action)        ← mutation, not a decision
  P1. budget.check()                ← halt if exceeded
  P2. limits.maxTurns               ← halt if exceeded
  P3. terminated check              ← halt if previously gate.terminate()'d

THE 6 STEPS (first match wins; 2b/4b are co-located arms of step 13 `flags`):
  1. tools.denylist                 → deny (action)
  2. content.denyPatterns           → deny (action)
        (content.unserializable — an action that cannot be serialized for
         pattern matching (cycle, BigInt, throwing toJSON/getter) fails CLOSED
         here rather than being waved through unmatched; also reachable on its
         own from step 4's ask check if content.denyPatterns is configured [])
  2b. flags deny                    → deny (action; action[field] value maps to "deny")
  3. per-action-type deny rules     → deny (action)
        bash.denyPatterns / bash.allow / bash.invalidCmd (when action.type === "bash")
        fs.deny / fs.readScope / fs.writeScope / fs.{read,write}Scope.symlinkRoot / fs.invalidPath (when read/write/edit)
        net.allowDomains / net.denyPrivateIps / net.invalidUrl (when fetch)
        limits.maxChildren / limits.maxDepth (when spawn)
        tools.denyArgPatterns (any tool with matching args)
        (*.invalid* — present-but-non-string cmd/path/url is denied, not waved
         through; closes a type-confusion fail-open, v0.5)
  4. content.askPatterns            → askHuman (action; resolved via humanChannel)
  4b. flags ask                     → askHuman (action; action[field] value maps to "ask")
  5. tools.allowlist enforcement    → set+match: allow; set+miss: deny (rule: tools.allowlist.exclusive)
     (set to [] = scope of nothing = deny all; a non-array denies via tools.allowlist.invalid;
      an ABSENT/null key ASKS with tools.allowlist.unset, ruling #86 §9.3; in rwx mode that
      ask is skipped. bash.allow.unset / net.allowDomains.unset ask the same way at step 3,
      held until the step-5 denies have run, and raised before the step-4 asks)
  6. default                        → allow (rule: "default"; only reached when nothing above decided)
```

**Order rationale:** universal denies (1-2b-3) catch everything dangerous
regardless of who allowed what. Universal asks (4-4b) are the safety floor —
they fire even on allowlisted tools. Capability scope (5) restricts which
tools the agent can invoke at all. Default allow (6) is the bottom. **`flags`
(2b/4b) gates a structured field's value rather than a serialized-text match —
it is the deny/ask floor's structured complement to `content`, and sits before
the allowlist for the same reason `content` does: a flag may never be relaxed
by allowlisting the action's `type`.** Rule id `flags.<field>`. (bareguard-prd.md:310-317)

### 9.2 `tools.allowlist` is scope-only — NOT a trust shortcut

v0.4 of this PRD made allowlist short-circuit ask ("explicit listing =
explicit consent"). v0.6 reverses that. Allowlist now means **only "which
tools can be invoked at all":** (bareguard-prd.md:321-323)

- **Unset (`undefined`/`null`):** an ask with rule `tools.allowlist.unset` (ruling #86, §9.3); a deny when no humanChannel is wired. Before #86 this was "no effect; flow continues to step 6". `["*"]` opens every tool. rwx mode skips this ask.
- **Empty (`[]`):** a configured scope of *nothing* — every action is denied
  (rule: `tools.allowlist.exclusive`). `[]` is NOT "unset". (Changed — breaking,
  v0.14; previously `[]` was folded into unset and fell through to allow.)
- **Present but not an array** (`""`, `0`, `false`, `NaN`, a string, an object):
  denied (rule: `tools.allowlist.invalid`), same as `fs.invalidPath` /
  `net.invalidUrl` / `bash.invalidCmd`. `tools.denyArgPatterns.<tool>` is guarded
  the same way (rule: `tools.denyArgPatterns.invalid`) — a deny rule the gate
  cannot evaluate fails closed. Both are reachable only by mutating the config
  after construction; the constructor rejects these shapes outright. Previously the falsy ones read as unset
  and fell through to allow, and the truthy ones threw out of the gate.
- **Set with one or more entries:**
  - tool name matches → `allow` (rule: `tools.allowlist`).
  - tool name does not match → `deny` (rule: `tools.allowlist.exclusive`).

(bareguard-prd.md:325-338)

Both branches happen at step 5, AFTER `content.askPatterns` at step 4.
**Allowlisted tools still get asked** when they match a safe-default
askPattern (e.g., `delete`, `revoke`, `force-push`). (bareguard-prd.md:340-342)

**Why the change** (foot-gun surfaced in POC phase 2): the v0.4 rationale
("explicit allowlist = explicit consent") assumed users allowlist specific
destructive entries like `mcp:linear.app/delete_comment`. In practice, users
allowlist general tools (`bash`, `fetch`, `read`) for everyday capability,
and the short-circuit silently disables the safe-default ask floor. That
conflicts with the §11 promise that safe defaults are the floor, not the
ceiling. (bareguard-prd.md:344-350)

**For the v0.4 use case (silence ask on a specific known-destructive tool):**
- Trim or narrow `content.askPatterns` (caller-side override).
- OR use `tools.denyArgPatterns` for tool-specific rules.
- OR have the runner's `humanChannel` auto-approve known patterns.

The library no longer offers a "trust shortcut" via allowlist — that was the
foot-gun. (bareguard-prd.md:352-358)

### 9.3 Closed defaults: unset means ask (ruling #86; BUILT, released in 0.40.0)

**RULED (hamr, 2026-12-01; picks the same day changed the first draft from "deny" to "ask").** Built in one breaking release (the version number is not picked and is not written here). Every "Today" fact below was probed on a fresh `new Gate({audit:{path:null}})` before the change.

**The rule.** "Nothing inferred: say it or don't" now holds for every key that decides *what may run or be reached*. Unset, with no explicit opener, is an **ask** with a rule named `<config.key>.unset`. With no `humanChannel` wired an ask already becomes a deny (the existing "no humanChannel" path: `deny`, severity `halt`, same rule, reason suffixed `(no humanChannel registered)`), so a gate without a channel behaves as "unset = deny". A human `{decision:"allow"}` lets that ONE action through, recorded exactly like every other ask (`approval` audit line, final decision `allow` with rule `humanChannel.allow`); the next unset action asks again. Opening an area is a choice someone typed.

**Today, before this change (probed, empty config, `check()`):**

| Action | Outcome | Rule |
|---|---|---|
| `{type:"bash",cmd:"python -c 1"}` | allow | `default` |
| `{type:"fetch",url:"https://evil.example/x"}` | allow | `default` |
| `{type:"fetch",url:"http://169.254.169.254/"}` (cloud metadata) | allow | `default` |
| `{type:"send_email",tool:"send_email"}`, `{type:"mcp:linear.app/delete_comment"}`, `{type:"spawn"}`, `{type:"defer"}`, and even `{}` | allow | `default` |
| `{type:"read",path:"/etc/passwd"}` | deny | `fs.readScope.unset` |
| `{type:"write",path:"/tmp/x"}`, `{type:"edit",...}` | deny | `fs.writeScope.unset` |

**Area table (as built).**

| Area | Config key | Unset now | Explicit opener |
|---|---|---|---|
| Tool scope (allowlist mode) | `tools.allowlist` | ask `tools.allowlist.unset` | `tools.allowlist: ["*"]` (always worked; glob `*`). A narrower scope is a normal glob list |
| Tool scope (rwx mode) | `rwx` | rwx already denies by absence (`rwx.unlisted`); `tools.allowlist.unset` is SKIPPED when `rwx` is set | n/a |
| Bash | `bash.allow` | ask `bash.allow.unset` for any `bash` action (also with no `cmd`) | `bash.allow: ["*"]` as the ONLY entry. Under `rwx`, `bash.allow` is a construct throw already, so the unset ask is skipped there |
| Net | `net.allowDomains` | ask `net.allowDomains.unset` for any action carrying `url`/`args.url`, after `net.invalidUrl` and `net.denyPrivateIps`. Applies in rwx mode too | `net.allowDomains: ["*"]` as the ONLY entry |
| Private hosts | `net.denyPrivateIps` | default ON (a deny, not an ask): loopback, private, link-local, `169.254.169.254`, `localhost`, `*.localhost` (RFC 6761), one trailing dot (`localhost.`), `127.0.0.2`, IPv6 forms | `net.denyPrivateIps: false` (only an explicit `false`) |
| fs | `fs.readScope` / `fs.writeScope` | already deny, `fs.<scope>.unset`. **Decided unchanged: fs is NOT loosened to ask.** hamr raises it separately | scope roots |

**`"*"` as the sole entry (what each matcher does):**

- `tools.allowlist` uses `glob.js`; `["*"]` already meant everything. No change. A `"*"` mixed with other tools entries stays valid (it is redundant, not dangerous), so the mixed refusal is NOT applied to `tools.allowlist`.
- `bash.allow` is a literal word-boundary PREFIX list; `["*"]` used to allow nothing, so giving the sole entry a meaning breaks no sane config. Meaning: any command, the `bash.allow.shellMeta` check is skipped (it exists only because a prefix cannot bound what follows `;`). `bash.denyPatterns`, `content`, `flags`, `bash.classify` and the rest of the floor still run.
- `net.allowDomains` matches `host === d || host.endsWith("." + d)` with no wildcard syntax; the sole `"*"` means any host. The `*.domain` grammar of `hostMatcher` is a separate export and is NOT wired in. The private-host check runs BEFORE the allowlist, so `["*"]` still denies loopback unless `denyPrivateIps:false`.
- `"*"` mixed with other entries in `bash.allow` or `net.allowDomains` throws at construct (`invalid bareguard config: <key> "*" must be the only entry ...`) and denies `bash.allow.invalid` / `net.allowDomains.invalid` at check (a config swapped after construct), the same pair every config-shape key has.
- Why not a boolean (`net.allowAny: true`)? One more key, and it could coexist with a list. A sole `"*"` is one value in the key the operator already has to think about.

**`net.denyPrivateIps` is a hostname string check, no DNS.** It covers `localhost`, `*.localhost`, one trailing dot, and private/loopback/link-local IP literals (no other names: no `*.local`, no `*.internal`). A public name that resolves to `10.x` still passes; a rebinding domain passes (use a DNS-aware wall like barebox for that). It is defense-in-depth, not an SSRF boundary. A consumer whose wall checks private addresses AFTER DNS (barebox) is stronger than this check and writes `denyPrivateIps:false`.

**Out of scope, on purpose (not permissions):**

- `budget`, `limits.maxTurns/maxToolRounds/maxChildren/maxDepth`, `defer.ratePerMinute`, `spawn.ratePerMinute`: caps. "Unset = no cap" is a statement about quantity, not about what may happen; `spawn` is itself a tool the allowlist now governs.
- `content`, `flags`, `tools.denylist`, `tools.denyArgPatterns`, `bash.denyPatterns`, `bash.classify`, `fs.deny`: deny/ask layers that only narrow. `content` safe defaults are already ON (§11).
- `secrets` redaction (default ON), `rubric` (opt-in grading), `humanChannel` (unset: an ask denies; the gate warns).

**Interactions.**

1. Order and ONE ask. The unset asks are raised right after the step-3 denies pass, BEFORE the step-4 asks. Step 5 and the step-4 checks are evaluated first: a deny anywhere (denylist, content deny, flags deny, `fs`, `net.denyPrivateIps`, `tools.allowlist.exclusive`, `rwx.unlisted`, `tools.denyArgPatterns`, rate limits, `content.unserializable`) wins over a held unset ask. Then the action gets exactly ONE ask. When several unset areas apply (e.g. a bash action carrying a url with `bash.allow` and `net.allowDomains` unset), that one ask names every one of them; asks that coincide with it (`bash.classify`, `content.askPatterns`, `flags.<field>`, an rwx ask) are folded into the same ask, so no approval can skip a question it was not shown. Shape (chosen to fit the existing ask audit line, which already carries `classification`/`tier` and `rwxLetters`): `rule` = the first unset rule in step order (bash, net, tools); `reason` lists each unset area with its message and each coinciding ask as `also asks <rule>: <reason>`; additive fields `unset` (array of every unset rule name) and `also` (array of the coinciding rule names) on the decision, the humanChannel event and the `gate` audit line; the classify `classification`/`tier` and the rwx `rwxLetters`/`rwxLetter`/`rwxMarker` fields ride the same ask exactly as on their own asks. One human `allow` covers everything named. A single unset area with nothing coinciding keeps the plain shape (no `unset`/`also`). Example audit line: `{"phase":"gate","decision":"askHuman","severity":"action","rule":"bash.allow.unset","reason":"bash.allow.unset: ...; net.allowDomains.unset: ...; tools.allowlist.unset: ...; also asks bash.classify: command classified destructive (tier 2)","classification":"destructive","tier":2,"unset":["bash.allow.unset","net.allowDomains.unset","tools.allowlist.unset"],"also":["bash.classify"]}`.
2. rwx vs allowlist: mutually exclusive (construct throw, unchanged). Closing `tools.allowlist` does not add a third state: no `rwx` and no `tools.allowlist` is the new ask; either one set is a say. **rwx users must set `net` too:** `rwx` alone no longer lets `url`-carrying actions through quietly. box will write `net:{allowDomains:["*"], denyPrivateIps:false}`.
3. **`gate.allows()` (the silent hole, closed).** `allows()` returned `outcome !== "deny"`, so it treated ANY ask as allowed (probed on 0.39.0: a `content.askPatterns` hit and a `flags` ask both give `allows() === true`). Used by bareagent's `filterTools` and by `canRead` in the directory-grep tools (bareloop `src/tools.js` `canRead`, fwdloop), unset-means-ask would have made every tool visible and every file readable with nobody asked. Required, and built: `allows()` returns `false` when the decision is one of the three `*.unset` asks, and is unchanged for every existing ask rule (released behaviour). So `filterTools` hides the tool and `canRead` prunes the file. Quiet failure mode to know: a consumer that has not migrated sees an empty menu and an empty grep, with no error, from `allows()`; a `check()` of the same action names the rule. `allows()` never calls the `humanChannel`.
4. `llm`: `gate.record({type:"llm"}, ...)` does NOT run the step evaluation, so budget accounting is unaffected. Only code that calls `gate.check({type:"llm"})` needs `"llm"` in the allowlist (or `["*"]`).
5. **A humanChannel makes an unset louder than a deny.** Without `net` set, every url-carrying action raises an ask, in every mode, and the ask/hold shows the raw rule (e.g. `net.allowDomains.unset`). A channel that answers `{decision:"terminate"}` (bareloop does, on both product gates: `planrun.js:2584`, `authorscout.js:327`) turns an unset ask into a TERMINATE of the run: an un-migrated harness ends on its first unset action, harder than a deny. Openers must ship in the same change as the version bump, never as a follow-up. Loopback/private hosts still DENY (not ask) via `denyPrivateIps` unless it is `false`.
6. Cold-start / budget-only users: a gate used only for budget and limits, with tools run through `gate.check`, asks (denies with no channel) for every tool. They write `tools: { allowlist: ["*"] }`, and `bash: { allow: ["*"] }` / `net: { allowDomains: ["*"] }` only if they run those.
7. Safe defaults: `content.denyPatterns` (`rm -rf /`, `DROP TABLE`, `--force`) run at step 2, before any of this; `bash.allow: ["*"]` does not turn them off.
8. `rwx.askUnheld`/`askOn` are unchanged.

**Rule names (released names never change; all new ones are additions).** New: `tools.allowlist.unset`, `bash.allow.unset`, `net.allowDomains.unset`. Existing and untouched: `tools.allowlist.exclusive`, `tools.allowlist.invalid`, `bash.allow`, `bash.allow.invalid`, `bash.allow.shellMeta`, `net.allowDomains`, `net.allowDomains.invalid`, `net.invalidUrl`, `net.denyPrivateIps`, `fs.<scope>.unset`. Bad CONFIG gives `<key>.invalid`; unset gives `<key>.unset`. A mixed `"*"` reuses `.invalid`.

**Consumers (read-only grep 2026-12-01, updated with the answers the consumers gave; all of them pin an older minor and adopt on an explicit bump, nothing breaks until then).**

| Consumer | Gate configs found | Closed already | Would start asking (deny with no humanChannel) | Keys to add |
|---|---|---|---|---|
| bareloop (`feat/one-schedule-list`) | `src/planrun.js:2548`: `fs`, `tools.denyArgPatterns`, `tools.allowlist` ONLY on MCP-granting steps, `budget`, `limits`, `audit`, `secrets`, `humanChannel`. `src/authorscout.js:322`: `fs` (read-only), `limits`, `audit`, `secrets`, `humanChannel`. No `bash`, `net`, `rwx` | `fs` | Every non-MCP step: TERMINATES the run on its first unset action (humanChannel answers `terminate`; not "would ask the person"): `read/write/edit` and the `ctx_stash/ctx_remember/ctx_forget` types (its `toolAction` comment says "default-allow through the gate"). authorscout: `read` | `tools.allowlist` on EVERY step (the granted verb types, as `mcpAllowlist` builds for MCP steps); authorscout `["read"]`. UNKNOWN: whether any bridge/MCP tool carries `args.url` (it would then need `net.allowDomains`); the poc and battery scripts under `poc/`, `scripts/` build their own Gates and were not inspected |
| fwdloop (`one-owner-words`) | `src/primitives.js:369` builds a Gate (the earlier grep missed it); `tools.allowlist` only on MCP steps today | `fs` (per its config) | every non-MCP step action (ask; deny with no channel) | step verbs in `tools.allowlist` plus `net:{allowDomains:["*"]}`; reads `gate.allows()` via `canRead`, covered by Interactions 3 |
| multis (`main`) | `src/governance/gate.js` `buildGateConfig`: `bash.allow` (only when `governance.commands` exists), `fs` (only when `governance.paths` exists), `secrets`, `content`, optional `flags`, `budget`, `limits.maxToolRounds`, `audit`, `humanChannel` | `fs` (when paths set) | Every tool not `bash`/`read`/`write` (no `tools.allowlist`); `bash` when `governance.commands` is absent; any url-carrying action (no `net`) | `tools.allowlist` built from its tool table (it already maps names with `TOOL_TYPE`); `bash.allow` always present or `["*"]`; `net.allowDomains` for its fetch/browse tools. UNKNOWN: which multis tools carry `url` |
| barebox (`m17`) | `src/policy.js:185` `gateFor`: `rwx`, `budget.sharedFile`, `content` emptied, `flags`, `humanChannel`. `src/proxy.js:210` audit-only `sbxGate` (never `check()`ed) | tools and bash by rwx; `fs` n/a | EVERY action (BOX CONFIRMED: it writes `net:{allowDomains:["*"], denyPrivateIps:false}`, its wall checks private IPs after DNS): its actions are `{type:"net", tool, url, ...}` (`proxy.js:598`, `:1039`), so step 3 raises `net.allowDomains.unset` before rwx runs | `net: { allowDomains: ["*"] }` (host choice stays in its own matcher and rwx rows). If Q1 lands, `denyPrivateIps` default ON could deny its local-LLM/loopback hosts: UNKNOWN, barebox to confirm. The audit-only gate needs nothing |
| litectx (`main`) | no Gate in `src/`; `src/writegate.js` is duck-typed, calls `.check` on a `memory.write` action; `poc/write-gate-emitter-poc.mjs` builds one (not inspected) | n/a | the host's Gate: `memory.write` needs allowing | host adds `"memory.write"` to `tools.allowlist`. UNKNOWN: whether any host builds a Gate for litectx besides the poc |
| bareagent (`main`) | `src/bareguard-adapter.js` builds none: `wireGate` takes the caller's Gate; JSDoc example (line ~148) is `budget`+`limits`+`audit` only. `bin/cli.js:171` builds `new Gate({...cfg.gate})` from the USER's config. `examples/with-bareguard.mjs:44`: `budget`, `limits`, `fs`, `bash.allow`, `audit` | `fs` | JSDoc example and any `cfg.gate` without a tools scope: `filterTools` empties the menu, `policy` denies. The with-bareguard example: every non-shell tool (and shell tools via `tools.allowlist.unset`) | adapter sets `action.tool = toolName`, so `tools.allowlist` lists tool NAMES (`shell_read`, ...) or `["*"]`; the example gains one `tools.allowlist` line and the JSDoc example too; `cli.js` docs mention it |

Confirmed answers so far: **bareloop** terminates the run on an unset ask (its humanChannel answers `{decision:"terminate"}` on both product gates, `planrun.js:2584`, `authorscout.js:327`), so every non-MCP step and authorscout's `read` need `tools.allowlist` before the bump; the earlier "would ask the person" reading was wrong. **box** (barebox) writes `net:{allowDomains:["*"], denyPrivateIps:false}` because its wall checks private addresses after DNS. **fwdloop** builds its Gate at `src/primitives.js:369` (the earlier grep missed it); it sets an allowlist only on MCP steps today and would add the step verbs plus `net:{allowDomains:["*"]}`. **loop** reads `gate.allows()` via `canRead`: covered by the rule in Interactions 3.

**Shipping.** One breaking minor (pre-1.0, deliberate); CHANGELOG "Breaking" lists the three rules, the sole-`"*"` openers, the mixed refusal, the `filterTools`/`canRead` effect, `denyPrivateIps` default ON, the terminate case and the ship-openers-with-the-bump rule, with this migration snippet:

```js
// before (0.x): budget-only gate, everything else silently allowed
new Gate({ budget: { maxCostUsd: 5 } });

// after: say what is open
new Gate({
  budget: { maxCostUsd: 5 },
  tools:  { allowlist: ["*"] },      // or a real list: ["read", "write", "mcp:linear.app/*"]
  bash:   { allow: ["*"] },          // only if the agent runs commands; or ["git", "ls"]
  net:    { allowDomains: ["*"] },   // only if the agent fetches; or ["api.example.com"]
  // net: { allowDomains: ["*"], denyPrivateIps: false }  // loopback/private hosts reachable on purpose
});
```

**SemVer surface:** the three `*.unset` rule names, the additive `unset`/`also` fields on the decision, the humanChannel event and the `gate` audit line, the sole-`"*"` meaning for `bash.allow` and `net.allowDomains`, the `.invalid` refusal of a mixed `"*"`, the unset-asks default of the three keys, `denyPrivateIps` default ON, and `allows()` being `false` for the three unset asks.

**Added after #86 (ruling #88, unreleased):** `gate.explain(actionOrName)`, the pure "why" twin of `allows()`: `{ allowed, outcome, rule, severity?, unset?, also? }`, `allowed` always equal to `allows()`, `unset` always an array when present, no `reason`. Spec: `rubric-prd.md` §12 #88.

**Open questions.**

1. (hamr) `{}` (an action with no `type`) used to allow; now asks via `tools.allowlist.unset`, and with `["*"]` open still allows. Should an action with no `type` and no `tool` deny `tools.invalidTool` always? (Separate; not part of this ruling.)
2. (hamr) fs stays deny (decided unchanged); whether fs should become ask is raised separately.
3. (hamr) Cap keys left out on purpose (above). Confirm.
4. (consumers) Rows still marked UNKNOWN in the table above (multis tools carrying `url`, litectx hosts, bareloop bridge tools carrying `url`).

## 10. Public API

```js
import {
  Gate,                            // the orchestrator class
  redact,                          // standalone redaction helper
  defaultAuditPath,                // path resolver matching env-var convention
  BudgetUnavailableError,          // thrown on lock failure / corrupt budget file
  SAFE_DEFAULT_DENY_PATTERNS,      // exposed in case you want to extend
  SAFE_DEFAULT_ASK_PATTERNS,       // exposed in case you want to extend
  globToRegex, matchAny,           // glob helpers (v0.1: `*` only)
  hostMatcher,                     // exact-host / `*.domain` matcher (ruling #84, shipped in 0.38.0)
} from "bareguard";

const gate = new Gate({
  bash:    {
    allow: ["git", "ls", "cat", "rg"],
    denyPatterns: [/rm\s+-rf/, /sudo/, /curl.*\|.*sh/],
  },
  budget:  {
    maxCostUsd: 5.00,
    maxTokens: 100_000,
    sharedFile: process.env.BAREGUARD_BUDGET_FILE || null,  // null = process-local
  },
  fs:      {
    writeScope: ["./", "/tmp/agent"],
    readScope:  ["./", "/tmp/agent", "/etc/hostname"],
    deny:       ["~/.ssh", "/etc/passwd", "/.git/config"],
  },
  net:     {
    allowDomains: ["api.anthropic.com", "github.com"],
    denyPrivateIps: true,
  },
  limits:  {
    maxTurns: 50,
    maxChildren: 4,
    maxDepth: 3,
  },
  tools:   {
    allowlist: ["bash", "read", "write", "fetch", "spawn", "defer",
                "mcp_discover", "mcp_invoke", "mcp:linear.app/*"],
    denylist:  ["mcp:*/admin_*", "mcp:*/delete_*"],
    denyArgPatterns: {
      "mcp:linear.app/update_issue": [/priority.*critical/i],
    },
  },
  secrets: {
    // Key-aware redaction is DEFAULT-ON (BG-1) even with no `secrets` block:
    // case-insensitive keys apiKey / api_key / authorization + value patterns
    // `Bearer …` / `sk-…` are blanked on every audit line. These layer on top:
    envVars:  ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GITHUB_TOKEN"],
    patterns: [/sk-[A-Za-z0-9]{40,}/, /ghp_[A-Za-z0-9]{36}/],
    keys:     ["X-Api-Key", "*_token"], // extend the default key set (suffix glob ok)
    // redactKeys: false,               // opt out of the default-on backstop entirely
  },
  content: {
    // omit to keep safe defaults from §11; or override:
    // denyPatterns: [...],
    // askPatterns:  [...],
  },
  audit:   {
    path: undefined,                 // default: $XDG_STATE_HOME/bareguard/<run-id>.jsonl
    // children inherit via env var BAREGUARD_AUDIT_PATH set by parent
  },
  // ONE callback for all human escalations (ask + halt + topup + terminate)
  humanChannel: async (event) => {
    // event.kind: "ask" | "halt"
    // event.action / event.severity / event.rule / event.reason / event.context
    return { decision: "allow" | "deny" | "topup" | "terminate", newCap?, reason? };
  },
});

// Three call sites, total:
const cleanAction = gate.redact(action);
const decision    = await gate.check(cleanAction);   // returns terminal allow/deny
await gate.record(cleanAction, result);

// Or one composed call:
const result = await gate.run(action, executor);

// Pure-query catalog pre-filter (no audit, no budget delta):
const ok = await gate.allows(action);                 // or gate.allows("tool_name") shorthand

// Halt context — deterministic stats over audit log:
const ctx = await gate.haltContext();

// Explicit (non-human-driven) terminate / cap raise:
await gate.terminate("operator finished cleanly");
await gate.raiseCap("costUsd", 10.00);
```

**That is the entire surface.** No subclassing, no plugin system, no hooks
framework, no DSL. `new Gate(config)` is the only canonical constructor. (bareguard-prd.md:450-451)

### 10.1 The `humanChannel` contract (what bareguard does with each return)

| `decision` | Behavior |
|---|---|
| `"allow"` | Emit `phase: "approval"` audit line; gate.check returns terminal `allow`. |
| `"deny"`  | Emit `phase: "approval"`; gate.check returns terminal `deny` with severity preserved from the original ask/halt. |
| `"topup"` | Only meaningful for halt severity. Validates `newCap`. Calls `gate.raiseCap` internally (audit `phase: "topup"`). Re-evaluates the gate.check; max 5 topup iterations to prevent loops. For ask-severity events, treated as allow. |
| `"terminate"` | Emit `phase: "approval"` + `phase: "terminate"`; gate becomes sticky-terminated. Every subsequent check returns `deny` + halt + `rule: "gate.terminated"`. |

(bareguard-prd.md:455-460)

If `humanChannel` is **not registered** and an ask/halt fires:
- One-time stderr `WARN` line on first occurrence.
- Returns `deny` + halt + `rule: "...originalRule..."` + reason `"...originalReason... (no humanChannel registered)"`.
- Behavior is correct for headless / CI runs (deny = safe default when no
  human present).

(bareguard-prd.md:462-466)

**bareguard never caches humanChannel returns.** Every ask reaches `humanChannel` fresh — no allowlist of past `yes` answers, no TTL'd decision memo, no "you approved this shape once, don't re-ask." That's a deliberate non-goal (§17): "same action" has no universal definition (same args? same arg shape? same session? what TTL?), and that choice belongs to the runner's UX, not this library. README Recipe 8 ships a ~25-line wrapper that adds sticky approvals on top of the channel without touching the gate. (bareguard-prd.md:468)

**Optional `humanChannelTimeoutMs`** (default: unset = wait forever). When set on the Gate config, bareguard races the `humanChannel` promise against a timer. If the timer wins, gate.check resolves to `{ outcome: "deny", severity: "halt", rule: <originalRule>, reason: "humanChannel timeout after Xms" }` and emits a `phase: "approval"` audit line carrying the timeout reason. The timeout always denies — there is no allow-on-timeout default. Callers wanting allow-on-timeout (e.g. autonomous fleets where one stuck branch shouldn't pin a worker) must implement that policy inside their own `humanChannel`, so the choice is explicit in user code, not a bareguard default. The pending channel promise is not cancelled; if it later resolves, the result is dropped (the agent will re-prompt on the next gate.check). (bareguard-prd.md:470)

**`event.action` is ALWAYS the action being checked (v0.4 contract).** For ask events this is the action that fired the askPattern / approval rule. For halt events the cap was already exhausted on entry — this specific action did not by itself trip it — but it is the action whose evaluation surfaced the halt, and the right hook for caller-attached routing context (e.g. `action._ctx` in multi-tenant adopters that need to route halt prompts back to the originating principal). bareguard treats `action` as opaque pass-through; whatever the caller attaches survives verbatim into `event.action` and into audit `phase: "gate" | "record"` lines. The dedicated `phase: "halt"` audit line remains action-less by design (operator grep target with `dimension / spent / cap / rule / awaiting`). (bareguard-prd.md:472)

### 10.2 `gate.allows(action)` — the catalog pre-filter

Pure query, no audit write, no budget delta, no humanChannel call. Used by
callers (e.g., bareagent's `mcp_discover`) to filter a catalog before showing
it to the LLM. (bareguard-prd.md:476-477)

- Accepts a full action object **OR** a tool-name string (auto-wrapped to
  `{ type: name }`).
- Returns `true` for `allow` AND `askHuman` outcomes; `false` for `deny`.
  Reason: hiding ask-gated tools from the LLM means the agent never tries
  them, never gets the prompt. The whole point of askHuman is "human decides
  at invoke time" — that requires LLM visibility.

(bareguard-prd.md:480-485)

```js
const filtered = catalog.filter(t => gate.allows(t.name));
```

### 10.3 Primitives manifest (`primitives.json`)

Author-time discovery, not a runtime tool surface — nothing in `src/` reads
this file. An agent that has just `npm install`ed bareguard can read
`primitives.json` to learn what the package offers and how to call it,
without parsing prose. (bareguard-prd.md:493-496)

A primitive is any exported symbol whose JSDoc block carries an `@when` tag —
the tag is the inclusion marker, so there is no separate target list that can
drift from the source. `@when` / `@fails` / `@example` are the only
hand-authored fields on each entry; `name` / `import` / `signature` /
`category` are derived from the source. As of 0.18.1 the generator also
picks up `@when` on `Gate`'s own class METHODS. An explicit `@name
Class#method` override (e.g. `@name Gate#add`) is bareguard's naming
convention for these and still wins when present; the generator itself no
longer requires it — an unnamed method would render under its bare method
name, and two primitives that resolve to the same name is a hard generator
error, not a silent collision. `Gate#add`/`Gate#rwxTools`/`Gate#readAudit`
were added as harness-only rwx/audit verbs the AI
**building** a harness reaches for even though the running agent never
holds a `Gate` reference. 14 of the package's 15 public exports are
manifested (13 module-level primitives + `addToGates()`, which joined the
manifest in 0.18.1 for the same harness-only reasoning), plus the 3
`Gate#`-method entries above, for 17 manifest entries total.
`BudgetUnavailableError` remains deliberately excluded (a bare error class —
you catch it, you don't reach for it as a capability). (bareguard-prd.md:498-505)

The manifest carries **no `version` field**: `package.json` ships in the
same tarball and is the single authority, so a version stamped in
`primitives.json` would be a fourth pin that could only ever go stale — and
stale in a believable way, reading as authoritative while lying. (bareguard-prd.md:507-510)

```js
import primitives from "bareguard/primitives.json" with { type: "json" };
// primitives.primitives: [{ name, category, when, import, signature, fails, example }, ...]
```

Shipped via the `"./primitives.json"` exports subpath and `pkg.primitives`.
Generated by `scripts/gen-primitives.mjs` (`npm run build:primitives`);
`npm run check:primitives` (wired into CI) exits non-zero if the committed
file has drifted from source. `test/primitives-completeness.test.js` fails
if a new public export is neither manifested nor added to that test's
deliberate-exclusion allow-list, so a new export can't silently miss the
manifest. (bareguard-prd.md:518-523)

## 11. Safe defaults shipped out of the box

bareguard ships with these defaults baked into `content`. Users who want
pure-allow override with `content.askPatterns: []` and `content.denyPatterns:
[]`. Users who want stricter behavior add their own. (bareguard-prd.md:527-529)

```js
// Default content config (overridable):
{
  denyPatterns: [
    /\bDROP\s+TABLE\b/i,
    /\bDELETE\s+FROM\s+\w+(?!\s+WHERE)/i,    // unqualified DELETE
    /\brm\s+-rf\s+\//,                        // rm -rf /
    /:(force|--force|-f)\s/,                  // force flags in serialized args
    /\bTRUNCATE\s+TABLE\b/i,
  ],
  askPatterns: [
    /\b(delete|drop|revoke|truncate|destroy|remove|purge)\b/i,
    /\bforce[- ]push\b/i,
    /"method"\s*:\s*"(DELETE|PUT|PATCH)"/i,   // destructive HTTP in args
  ],
}
```

This is ~10 lines of regex and it covers ~90% of what gets agents in trouble. (bareguard-prd.md:549)

**Safe defaults are the FLOOR, not the ceiling.** They fire even on
allowlisted tools — that's the v0.6 reversal of the v0.4 short-circuit. If
they over-match for your use case, narrow them. The trade is intentional:
over-asking is recoverable; under-asking is incidents. (bareguard-prd.md:551-554)

### 11.1 Halt-vs-action severity classification

Every decision carries `severity: "action" | "halt"`.

- **`severity: "action"`** — per-action policy decision. The runner returns
  the result (or structured error) to the LLM and continues the loop.
- **`severity: "halt"`** — run-level limit exhausted. **The runner MUST NOT
  bubble it to the LLM.** bareguard handles halt internally by calling
  `humanChannel`; the runner only sees the post-human terminal allow/deny.

(bareguard-prd.md:558-564)

**Halt-severity rules:** `budget.maxCostUsd`, `budget.maxTokens`,
`budget.resource.<name>` (OQ3), `budget.unpriced` (v0.9, only when
`budget.failClosedOnUnpriced` is set and a finite `maxCostUsd` cap is active),
`limits.maxTurns`, `limits.timeoutSeconds` (v0.2), `gate.terminated`. Every
other rule is action severity. (bareguard-prd.md:566-570)

## 12. Audit trail spec

The audit log is bareguard's spine. **One file per agent family** — parent +
children + grandchildren all `appendFile` the same path. POSIX `O_APPEND`
guarantees atomicity for writes < `PIPE_BUF` (4KB on Linux/macOS); same
mechanism nginx access logs use. Windows uses a `proper-lockfile` fallback
(auto-detected via `process.platform`). Each Windows emit retries the lock for about 1.5 s (`retries: 10`, 20-200 ms apart), so with more than about 10 emitters in flight at once against one audit file, some `check`/`record`/`annotate` calls throw "Lock file is already being held" (seen on Linux with the same options; not reproduced on a real Windows harness). On Windows, bound concurrent emits per audit file, or give each high-concurrency gate its own audit file. POSIX takes no lock and is unaffected. (bareguard-prd.md:574-578)

**Format:** JSONL, one line per gated event, append-only.

**Default path** (in order, first that resolves):
1. `$XDG_STATE_HOME/bareguard/<root-run-id>.jsonl`
2. `$HOME/.local/state/bareguard/<root-run-id>.jsonl`
3. `./bareguard-<root-run-id>.jsonl` (cwd fallback)

Children inherit via env var `BAREGUARD_AUDIT_PATH` set by the parent. (bareguard-prd.md:582-587)

**Required fields on every line:**

```json
{
  "ts": "2026-04-30T14:32:11.482Z",
  "seq": 1247,
  "run_id": "uuid",
  "parent_run_id": "uuid|null",
  "spawn_depth": 1,
  "phase": "gate"
}
```

**Phases:**

| `phase` | When emitted | Phase-specific fields |
|---|---|---|
| `gate` | every `gate.check()` decision | `action`, `decision`, `severity`, `rule`, `reason` |
| `record` | every `gate.record()` after a successful execute | `action`, `result` (incl. `costUsd`, `tokens`, optional `pricing`) |
| `unpriced` | (v0.9) a `record()` whose cost could not be priced (`result.pricing === "unpriced"`, or a present-but-non-finite `costUsd`) | `action`, `aid`, `reason` |
| `approval` | `humanChannel` returned a decision | `decision`, `reason`, `newCap` |
| `halt` | dedicated grep target on halt | `dimension`, `spent`, `cap`, `rule`, `awaiting` |
| `topup` | runner / humanChannel raised a cap | `dimension`, `oldCap`, `newCap` |
| `terminate` | gate terminated (graceful) | `reason` |
| `annotate` | (v0.7) every well-formed `gate.annotate()` fact (Part 2 §8.2) | `surface`, `verdict`, `where`, `meta` |
| `annotate_dropped` | (0.30.0, ruling #71) the annotation buffer evicted a fact: written on the first eviction, then once per 256 more (§12.1). Nothing else changes | `dropped` (cumulative evictions for the gate's life; a drain does not reset it) |
| `annotate_malformed` | (v0.13) a `gate.annotate()` call whose fact could not be read — no `surface` boolean, or the read itself threw (Part 2 §8.2.1). Nothing buffered; no decision changed | `reason` (`not-an-object` \| `array` \| `missing-surface` \| `unreadable`) |

(bareguard-prd.md:589-614)

**Properties:**

- Redaction happens **before** gate sees the action. Audit lines never
  contain action-side secrets. (bareguard-prd.md:618-619)
- **Caller is responsible for redacting tool results** before passing to
  `gate.record`. bareguard ships the `redact()` helper — apply to results too. (bareguard-prd.md:620-621)
- Budget remaining = `initial - accrued(record lines)` over the log.
  Reconstructable from the audit log on cold start (used when the budget
  file is missing/corrupt). **(v0.9)** The reconstruction accrues each
  `record` line through the *same* sanitizer as live accrual (`sanitizeSpend`:
  clamp negative deltas, skip unpriced/non-finite costs) — so a cold-start
  rebuild can never diverge from live spend (a raw sum would re-apply negatives
  the live path rejects and under-enforce the cap after a restart). (bareguard-prd.md:622-628)
- Monotonic `seq` per gate instance. Helps detect gaps within a process. (bareguard-prd.md:629)
- **Truncation:** lines > 3.5KB (safety margin under PIPE_BUF) get truncated
  with explicit `_truncated: true` boolean at line root for downstream
  consumers, plus inline `[TRUNCATED:n bytes]` markers in the field that
  was cut. (bareguard-prd.md:630-633)
- **Unserializable payload:** if the line cannot be `JSON.stringify`d at all
  (a cyclic `action`/`result`, a `BigInt`, a throwing `toJSON`/getter), it
  degrades to a scalars-only line tagged `_dropped: "payload not
  serializable"` instead of throwing out of the gate and losing the line —
  the decision, rule, correlation ids, and the round's spend (re-derived
  `result.costUsd`/`.tokens`/`.pricing` and `action.type`) still survive.
  If even that re-derivation throws (a throwing getter on those fields), the
  line is tagged `_dropped_carriers: true` instead of losing the whole line. (bareguard-prd.md:634-641)
- **Key-count bound (the scalars-only backstop's own bound):** the two
  backstops above (oversize-line, unserializable-payload) both reduce to a
  scalars-only line whose per-field VALUES are clipped but whose top-level
  KEY COUNT was, until this fix, unbounded — many caller-supplied top-level
  scalar keys could still push the reduced line back over 3.5KB. `boundKeyCount`
  now drops the largest droppable keys first, re-measuring after each, stamping
  `_dropped_keys`/`_dropped_bytes` so the loss is loud and countable. A frozen
  `MUST_KEEP_KEYS` table protects the routing/correlation fields the line
  format depends on plus the budget-rebuild carriers (`dimension`/`newCap` on
  a `phase:"topup"` line; `action.type`/`result.costUsd`/`.tokens`/`.pricing`
  are re-derived separately and never top-level scalar keys here). A
  genuinely-final guard covers the case where even that must-keep core does
  not fit `MAX_LINE_BYTES` — not reachable with today's fixed key set and byte
  caps, but present so the "never over the cap" invariant holds with no
  exception: it falls back to `{ts, seq, run_id, _dropped_keys,
  _dropped_bytes, _dropped_core: true}`, or a bare `{_dropped_core: true}` if
  even that doesn't fit. On a `_dropped_core` line, `phase`/`decision`/
  `dimension`/`newCap` and the re-derived spend carriers are NOT preserved —
  a cold-start budget rebuild would not see that round at all. (bareguard-prd.md:642-660)

**Output sink:** file path OR callback function. Nothing else. (Datadog,
Loki, S3 are caller-side adapters.) (bareguard-prd.md:662-663)

**Fileless mode (v0.4, test-only):** setting `audit.path: null` explicitly
puts the Audit instance in in-memory mode. `emit` pushes parsed line
objects onto `gate.audit.entries`; no fs writes, no PIPE_BUF truncation.
`audit.readAll()` returns the in-memory entries. Intended for unit tests
that want to assert on the audit stream without stubbing fs. Distinct
from `audit.path: undefined` which falls through to env var / XDG default. (bareguard-prd.md:665-670)

### 12.1 Annotation buffer cap and the partial `meta` bound (ruling #71)

Ruling #71 (hamr, 2026-10-30; shape agreed with the barebox sandbox, the only live `gate.annotate`
caller). Full text here; the number is registered in `rubric-prd.md` §12. Two bounds, no change to
what `annotate` decides (it still decides nothing) and none to any gate decision.

1. **Buffer cap.** The gate buffers at most **256** annotation facts. The number is internal and
   NOT exported (no `ANNOTATION_LIMITS`: exporting it would make a future tightening breaking).
   It applies to `surface: true` and `surface: false` alike. A push that would exceed it evicts
   the OLDEST `surface: false` fact; if none is buffered, the oldest fact overall. (When the
   buffer is full of `surface: true` facts and the incoming fact is the only `surface: false` one,
   it is the one evicted.) A flood of honored facts therefore cannot displace a `broke` fact.
   Sink 1 is unchanged: every well-formed fact still gets its `annotate` audit line, evicted or
   not. `drainAnnotations()` and ride-the-next-ask return what remains in the buffer, as before.
2. **`annotate_dropped` audit phase.** Written after the `annotate` line of the fact that caused
   the eviction: on the first eviction, then once per further 256 (cumulative `dropped` 1, 257,
   513, ...). Fields: `dropped`, the cumulative count of evictions for the gate's life (a drain
   does not reset it). Not one line per eviction. An audit write failure propagates, like every
   other phase; the eviction itself is a plain splice and cannot throw.
3. **Partial `meta` bound, source.** `meta` is still capped at 1000 bytes serialized, but no longer
   all-or-nothing. Over the cap, whole TOP-LEVEL keys are dropped, LARGEST serialized pair first
   (ties: key name ascending, so the result is deterministic), until the surviving keys plus the
   markers fit in 1000 bytes. Strings are never cut. Result: the surviving keys + `_truncated:
   true` (stays a boolean) + `bytes` (the original size) + `_droppedKeys` (names; at most 16 and
   about 250 bytes of them, each clipped to 64 chars + an ellipsis) + `_droppedKeysMore` (only when
   names were left off the list: how many). An array `meta`, or one where nothing fits beside the
   markers, ends as `{_truncated, bytes}`. Unserializable stays `{_unserializable: true}`. The
   decoupled JSON-round-trip copy and `__proto__` stripping at every depth are unchanged.
4. **Marker collision.** The markers win. When the bound fires, a caller key named `_truncated`,
   `bytes`, `_droppedKeys` or `_droppedKeysMore` is removed before anything is measured and is
   listed in `_droppedKeys`, so a caller cannot forge "not truncated". A `meta` under the cap is
   the caller's own data and rides unchanged, such keys included.
5. **Partial `meta` bound, audit line.** The re-bound after redaction used to replace `meta`
   wholesale with `{_truncated, bytes}` once it passed 200 bytes. For `meta` it now applies the
   same rule with the same 1000-byte cap (one shared helper, `src/primitives/bound-keys.js`):
   redaction-expanded keys are dropped, short keys (`id`, `rid`, `agent`) stay on disk. The source
   bound's `bytes` and `_droppedKeys` are carried forward and the new names appended. The 3500-byte
   line cap and the later fallbacks are untouched, and nothing about `action`/`aid`/`rid`/`tool`
   on `gate`/`record` lines changes (a long `url` in `action` still clips to 200 bytes).
   The other wholesale fields (`keys`, `gaps`, `fault`, ...) keep `{_truncated, bytes}`.

**SemVer surface (shipped in 0.30.0):** the `annotate_dropped` phase and its `dropped` field; the
`_droppedKeys` and `_droppedKeysMore` meta markers and the partial `meta` bound (largest key first,
markers win, `bytes` = original size) at both bound points. The cap value 256 is deliberately not
on the surface.

### 12.2 `haltContext()` reads the audit tail, not the whole file (ruling #72)

Ruling #72 (2026-10-30; a barebox measurement: 3.68 GB read and a 776 MB heap peak on 16 MB of
live data, 10 MB shared file, 20 agents, OOM at `--max-old-space-size=48`). A cost fix; **no
contract change**: `haltContext()` and `event.context` return the same shape and, over an append-only audit file, exactly what they returned. A file that is replaced or rewritten is handled as below; one residual is stated.

`haltContext()` ran on every ask/halt and did `audit.readAll()`, so asks over a run were O(n^2)
and every gate sharing a file slowed the others. Now each gate keeps a small tally (byte offset
consumed, summed cost and tokens, record count, last five `costUsd`, first and last `ts`) and
reads only the bytes after its offset, in 64 KiB chunks, consuming complete lines only (split on
byte 0x0A; a partial trailing line waits for the next call). Records written by other gates or
processes on the same file are still counted: the total stays family-wide. Same expressions, same
file-order float sums. Calls are serialized per gate, so parallel asks neither double-count nor
re-read; a failed read leaves the tally as it was. File missing: empty. The tally also keeps the file's
`dev`/`ino` (from the open handle, read as BigInt) and the WHOLE last complete line it consumed (from the byte after the
previous newline, or from 0, through its own newline), stored as its byte length and a SHA-256, not as bytes. Before
reading on, the scan reads that many bytes back ending at the offset, compares the hash, and requires a newline just
before them (or the start of the file). Rescan from 0 when the file is shorter than the offset, has a different dev/ino
(rename rotation, delete+recreate), or does not hold that line there (copytruncate or an in-place rewrite that regrew
past it, including a reused inode number). If the platform reports ino 0 (some Windows filesystems) only size and the
line check apply. Bounded: every line `emit` writes is at most MAX_LINE_BYTES + 1 (3501) bytes, including each
fallback down to the bare `_dropped_core` marker, so the read-back is bounded; a longer line from a foreign writer is
anchored by its last 4096 bytes only (no line-start check). Residual, not detected: a file rewritten in place (or
recreated with a reused inode) that holds a byte-identical whole line ending at the old offset. Every audit line
carries `ts` (ms), `seq` and `run_id` (a random UUID unless a stable `runId` is configured); lines written inside
`check`/`record` (gate, halt, approval, topup, record, unpriced, budget_warn) also carry a random `aid`. Phases without
`aid` (annotate*, rubric*, rwx.*, terminate, the direct topup) still carry `ts`+`seq`+`run_id`, so a false match needs the
same run's same line at the same position (a replay or a hand-built file). A malformed complete line throws, as
`readAll` does, and the offset does not pass it. Fileless mode tallies by index into
`audit.entries`. The new reader is `AuditLog#scanFrom`, internal. Budget and limits state is NOT
used for the audit-derived fields. `readAll` is unchanged; init and rubric rebuilds, and
`countAuditWindow`, still read in full (once at construction or by window, not per ask).

## 13. Shared budget across processes

When a parent spawns a child and both should draw from the same budget
ceiling, configure `budget.sharedFile`. Implementation uses
`proper-lockfile` (the one allowed dep). (bareguard-prd.md:674-676)

**Format of the shared budget file (versioned per amendment §16):**

```json
{
  "version": 1,
  "cap_usd": 5.00,
  "spent_usd": 1.23,
  "cap_tokens": 100000,
  "spent_tokens": 24500,
  "started_at": "2026-04-30T14:00:00Z",
  "updated_at": "2026-04-30T14:32:11Z"
}
```

bareguard reads `version` on init and refuses unknown versions with a
`BudgetUnavailableError`. v0.1 only writes v1. (bareguard-prd.md:692-693)

**Refresh policy (lazy, not per-check):**

- On `init()`: read the file, populate local cache.
- After every `record()`: write under lock; refresh cache from post-write state.
- On lock acquisition (any reason): refresh while holding the lock.
- **NOT on `gate.check()`:** trust the local cache.

(bareguard-prd.md:697-700)

**Worst case:** another process's record between two of our checks isn't
visible until our next record or lock. Budget may be exceeded by one
action's spend. Halt fires reliably on the next check after a record.
Caps are soft by design. (bareguard-prd.md:702-705)

**Failure modes addressed:**

- Lock leftover from crashed process → `proper-lockfile` handles stale lock
  detection by default.
- Concurrent writes → serialized.
- **Torn/empty read under contention (v0.5.1)** → writes are atomic (serialize
  to a unique temp file, then `rename` over the target — atomic within a
  filesystem; an atomic replace on Windows via libuv). A plain `writeFile`
  (open `O_TRUNC`, then write) exposed a zero-length window where a racing
  reader could `JSON.parse` an empty string and misfire the corruption path
  below; the atomic write removes that window so a reader always sees a
  complete old-or-new file.
- Budget file corruption → JSON parse error surfaces; rebuild from audit log
  if possible, else surface `BudgetUnavailableError` and terminate cleanly.
  (Distinct from the torn-read case above, which is now eliminated — a parse
  error now means genuine corruption, not a transient truncation.)
- Cross-machine → NOT supported in v1. Single-machine only. See §17.

(bareguard-prd.md:707-723)

Children inherit the path via env var `BAREGUARD_BUDGET_FILE`, set by the
parent's `spawn` tool. (bareguard-prd.md:725-726)

### 13.1 Strict mode (v0.4, opt-in)

Default budget behavior is soft per §13: caps are tripped on the first
check AFTER `spent >= cap`. The previous action's spend is the slack —
unavoidable when cost is only known post-execute. (bareguard-prd.md:730-732)

`budget.strict: true` adds a pre-flight projection. The Budget instance
maintains a rolling buffer of the last 5 `record.result.{costUsd,tokens}`.
On every `gate.check` (PRE-EVAL halt phase), if the buffer has **≥3
samples**, bareguard halts when:

```
spent + last5Avg > cap
```

per dimension. The halt fires BEFORE the action executes, eliminating
the soft-cap slack at the cost of one "false halt" worth of variance
(when an unusually cheap action would have fit but the average wouldn't). (bareguard-prd.md:734-745)

- Rule name unchanged: `budget.maxCostUsd` / `budget.maxTokens` (so
  existing humanChannel routing keeps working).
- Reason string is distinct: `strict: spent $X + est $Y > cap $Z`.
- Cold start: <3 samples → behaves as soft (no projection halt).
- `humanChannel` `topup` re-evaluates as usual; once `cap > spent + avg`,
  the next check passes.
- **Per-instance, local-only.** The buffer is in-memory on each Gate.
  In shared-file multi-process setups, each Budget sees only its own
  deltas. Strict's intended use is tight-cap single-agent loops with
  variable per-turn cost, not cross-process consensus.

(bareguard-prd.md:747-756)

`budget.strict` defaults to `false`; existing adopters see no behavior
change. (bareguard-prd.md:758-759)

## 14. Spawn and defer guards

These primitives exist because of bareagent's `spawn` and `defer` tools. (bareguard-prd.md:763)

### 14.1 `limits.maxChildren` and `limits.maxDepth`

- **Per-parent:** a parent agent can spawn at most `maxChildren` children
  concurrently and over its lifetime.
- **Per-tree:** total depth from root cannot exceed `maxDepth`.

Tracked in the audit log; reconstructed on startup from the log if needed.
Without these, one bug spawns 10K agents and burns the budget in 30 seconds. (bareguard-prd.md:767-772)

### 14.2 `defer.ratePerMinute` (v0.2)

Caps how many `defer` actions a single agent run can pass through the
gate per minute. Default: **15** (down from the v0.4 baseline of 30 — easier
to relax than tighten). Prevents a confused agent from emitting 1000 jobs
into the queue. (bareguard-prd.md:776-779)

Counted from the audit log, not a separate counter file. Per-family
(across the spawn-tree rooted at the topmost `run_id`), not per-process —
otherwise children spawned by a fork-bomb-shaped agent each reset to
`0/cap`. Per-family scope is automatic: the audit file is keyed by
`root_run_id` and inherited by spawned processes via
`BAREGUARD_AUDIT_PATH`. (bareguard-prd.md:781-786)

### 14.3 `spawn.ratePerMinute` (v0.2)

Same idea for `spawn`. Default: 10. Prevents fork-bomb shapes even if
`maxChildren` is set generously. Composes with `limits.maxChildren`
(concurrency cap) and `limits.maxDepth` (depth cap) — this is rate, not
concurrency. (bareguard-prd.md:790-793)

Counted from the audit log, per-family — same mechanism as
`defer.ratePerMinute` (§14.2). (bareguard-prd.md:795-796)

### 14.4 Defense in depth: re-validate deferred actions on fire

A defer is **two separate `gate.check` calls against two distinct actions** —
the `defer` action at emit (which the rate cap counts), and the inner
action at fire (which goes through the gate independently). Each call
produces its own audit record. (bareguard-prd.md:800-803)

When the wake script reads a deferred action and invokes bareagent to fire
it, the fired action passes through the gate as its own type (`bash`,
`fetch`, etc.) — not as `defer`. A defer whose inner action would be
denied at fire time (budget exhausted, target file no longer in fs scope,
new content rule added) is denied at fire time. The audit log records
both the emit decision and the fire decision. (bareguard-prd.md:805-810)

### 14.5 Audit log as the rate counter

Both rate caps count records in the audit log within a trailing 60s
window. **No separate counter file.** Eliminates a second source of truth
and keeps cross-process correctness automatic via the existing single-file
audit (POSIX `O_APPEND`, family-scoped path, inherited across spawned
processes). One source of truth — the audit log — for both spend (`record`
phase) and rate (`gate` phase, type-filtered). (bareguard-prd.md:814-819)

## 15. The `tools` vs `content` distinction (frequently confused)

| Rule                       | Looks at                  | Match type | Outcome     | Example                                                |
| -------------------------- | ------------------------- | ---------- | ----------- | ------------------------------------------------------ |
| `tools.allowlist`          | tool name                 | glob       | allow (scope) | `"mcp:linear.app/*"`                                   |
| `tools.denylist`           | tool name                 | glob       | deny        | `"mcp:*/delete_*"`                                     |
| `tools.denyArgPatterns`    | action.args (per tool)    | regex      | deny        | `{ "update_issue": [/priority.*critical/] }`           |
| `content.denyPatterns`     | full serialized action    | regex      | deny        | `/DROP\s+TABLE/i`                                      |
| `content.askPatterns`      | full serialized action    | regex      | ask human   | `/\b(delete\|drop\|revoke)\b/i`                        |

(bareguard-prd.md:823-829)

**When to use which:**

- **`tools` rules** when the dangerous thing is identifiable by tool name.
  Cheap to express, zero false positives.
- **`content.denyPatterns`** for dangerous payload shapes that show up
  across many tools — SQL injection patterns, force flags, destructive HTTP
  methods.
- **`content.askPatterns`** for "probably fine but worth confirming."
  Prompts the human; doesn't block.
- **`tools.denyArgPatterns`** when you trust a tool generally but want to
  block specific argument shapes.

(bareguard-prd.md:833-841)

## 16. MCP governance (Path A)

bareguard governs MCP tools through the same primitives that govern bash
and fetch. There is no MCP-specific code in bareguard. (bareguard-prd.md:845-846)

### 16.1 The flow

1. `bareagent.mcp_discover()` — bareagent reads MCP server catalogs, caches
   for 30 days. **bareguard is not consulted.** Discovery is metadata
   access, not an action.
2. `bareagent.mcp_invoke(toolName, args)` — bareagent invokes the MCP tool.
   **bareguard's `tools` and `content` primitives check it** as it would
   any other action. Tool name (e.g., `mcp:linear.app/list_issues`) is
   glob-matched; args are regex-matched.

(bareguard-prd.md:850-856)

### 16.2 Why "Path A"

Path A is sufficient: same machinery as bash gov, just with longer tool
names. bareguard stays catalog-blind, which is a feature:

- The policy library doesn't grow MCP-shaped knowledge.
- It doesn't break when the catalog refreshes.
- Users can change MCP servers without touching bareguard config.

(bareguard-prd.md:860-865)

### 16.3 `gate.allows()` as an ergonomic, not a gov mechanism

bareagent can call `gate.allows(toolName)` during `mcp_discover` to filter
the catalog before showing it to the LLM. Pure context optimization. Gov
decisions still happen at invoke time via `gate.check()`. (bareguard-prd.md:869-871)

### 16.4 Tool name convention and glob semantics

`mcp:<server-host>/<tool-name>` — string convention bareguard glob-matches. (bareguard-prd.md:875)

**Glob in v0.1: `*` only, matches any character including `/`.** No `?`,
no `[abc]`, no escapes. Trade-offs:

- For denylists: safe (denies more, never less). `mcp:*/admin_*` catches
  `mcp:foo/admin_baz` AND `mcp:foo/admin_baz/sub/path`.
- **For allowlists: can over-grant.** `mcp:linear.app/*` matches
  `mcp:linear.app/list_issues` AND `mcp:linear.app/sub/foo`. Err narrow on
  allowlists; list specific tools when possible.

v0.2 may add shell-style `**` so `*` becomes "anything except `/`". Not
v0.1. (bareguard-prd.md:877-887)

## 18. Language & runtime

**Node.js 22 LTS+, ESM only.**

- **Stdlib:** `fs/promises`, `path`, `crypto`, `process`, `events`, `os`.
- **One allowed production dep: `proper-lockfile`** for the shared budget
  file (and Windows audit fallback). Justification: file locking with
  stale-lock detection is genuinely hard cross-platform. Inline
  implementations fail on NFS, Windows, and crashed processes.
- **No** `commander`/`yargs` — bareguard has no CLI of its own.
- **No** test framework in the package; tests use Node's built-in test
  runner (`node:test`).

(bareguard-prd.md:936-945)

**Production deps target: 1.** Hard target. Any deviation requires explicit
justification in the PRD. (bareguard-prd.md:947-948)

**TypeScript types (v0.5).** bareguard stays plain ESM JS — but the public API
carries full JSDoc, and `.d.ts` is generated from it (`tsc --emitDeclarationOnly
--allowJs`) into `types/`, built by the `prepublishOnly` script and shipped via
the `files` allowlist (not committed). JSDoc is the single source of truth; named
config types are importable from the root or the `bareguard/types` subpath.
`typescript` is a **dev** dependency only — the production-dep target of 1 is
unchanged. The `tsc` typecheck job runs `tsconfig.json` with `strictNullChecks`
enabled (v0.5.2), which gates the sources for null safety as well as validating
the JSDoc behind the emitted declarations. (Full `strict` stays off: the
hand-written JS trips ~130 unrelated strict errors that don't affect the public
types.) v0.5.0's separate strict consumer-resolution fixture was dropped in
v0.5.2 — it checked a stub while missing the real null hazards in the source, so
`strictNullChecks` on the source itself is both simpler and more thorough. (bareguard-prd.md:950-962)

---

## 23. rwx: operator-tagged capability letters for agent fleets (APPROVED FEATURE — hamr, 2026-09-22)

A second, **mutually exclusive** mode of control beside the closed `tools.allowlist`. The
operator tags every tool and every bash command with one letter, gives every agent a
three-letter ceiling, and the gate hands an agent only what its letters cover. The payoff is
**review at scale**: one file reads `researcher r--`, `fixer rw-`, `deployer rwx`, and a human
scans a fleet for `x` instead of reading per-agent allowlists. Idea handed over from a bareagent
design session (the "agent-as-MCP" exploration, parked;
`~/PycharmProjects/bareagent/docs/logs/agent-as-mcp-exploration.md`); the letter meanings below
were re-settled with hamr in the bareguard session of 2026-09-21 and **differ from the
handover** (`x` there = delegate). Moved from Future features (candidate) to an approved
feature by hamr on 2026-09-22, on the strength of the POC evidence in §23.14; target release
0.17.0 (see §23.17). The design below is settled; nothing in this section is open except
§23.18. (bareguard-prd.md:981-994)

### 23.1 The letters (settled; shared verbatim with rwxmap D87, 2026-09-22)

- **`r` = read:** changes nothing.
- **`w` = write:** changes things, the caller's own OR anyone else's, in a way a later write
  can set back. Sets, edits, creates, toggles (enable/disable, archive/unarchive,
  pause/resume…), cancels of something that can be resumed.
- **`x` = execute:** cannot be undone. Deletes and removals (any DELETE method, always, unless
  a trash/restore is named), revokes, expires, voids, sends, publishes, charges, pays,
  refunds, triggers a run.
- **Unsure → `x`.**

Whose thing it is is **not** a class test (editing another user's role is `w`; gate it with
`flags` if it should ask). A plain create is `w` (a delete undoes it); a create that also
sends, charges or runs is `x`. For bash, "triggers a run" means starting external work (CI, a
job, a deploy); running a local program is tagged by what that program changes. Letters
are **independent bits, spelled out** — no letter implies another: `-w-` (write-only sink: a
logger, a report-dropper) and `r-x` (a manager that reads and hands off) are both legal.
"Reversible" is the operator's call per action type — the same trust model as Axis B (Part 2
§6.6: reversibility read from the action's TYPE via operator config, never from the agent or
model). **Unsure → tag it `x`.** Close to the `x` of hamr's IETF draft (non-repeatable), with
none of its machinery (no chains, signatures or floors). (bareguard-prd.md:996-1016)

### 23.2 Two modes, pick one per gate

**allowlist mode** (today, the default: `tools.allowlist`, `bash.allow`/`denyPatterns`,
optional `bash.classify`) or **rwx mode** (§23.3). Not coupled, not layered: two primitives
doing the same job, so a gate uses exactly one. Both configured ⇒ **construct-time throw**,
same family as `assertArrayShapedConfig` — otherwise nobody knows which one is in charge. With
no `rwx` config, behavior is byte-identical to today. (bareguard-prd.md:1018-1024)

### 23.3 One file, `bareguard.rwx.json`

Three maps. bareguard ships a **starter file** derived from what it already curates (built-in
action types + common read/write commands), clearly marked as the shipped list; the operator
copies and edits it. **The committed file is never written to at runtime; since 0.18.0 a
harness may `gate.add()` to the gate's own in-memory copy of the tools map, tighten-only — never
the committed file itself (§23.21).**

The snippet below is illustrative and abbreviated — it is **not** kept row-for-row in sync with
the shipped file. The shipped `bareguard.rwx.json` (repo root) is the source of truth; read its
own `_notes` for the commands that must never be tagged `r` (`git diff`/`git show`/`git log`
`--output=`, `sed -i`, `tar -x`, `curl -o`, `find -delete`, `date -s`/positional) and for the
`git status` exception (§23.16 item 7).

```json
{
  "agents": { "researcher": "r--", "fixer": "rw-", "deployer": "rwx" },
  "tools":  { "read": "r", "fetch.get": "r", "write": "w", "edit": "w",
              "github.create_pr": "w", "deploy": "x" },
  "bash":   { "ls": "r", "cat": "r", "grep": "r", "git status": "r",
              "git add": "w", "git commit": "w", "npm test": "w",
              "git push": "x", "rm": "x" }
}
```

Wired as `rwx: { agent: "fixer", agents, tools, bash }`, where `agents`/`tools`/`bash` are the
maps parsed from `bareguard.rwx.json` by the caller — bareguard takes the parsed object, never a
file path (§23.13 decision 4). Tags live in **operator config, never on the tool definition** —
the reason is **authorship**, not visibility: a tool definition is written by the tool's author
(for MCP, an outside server that could call itself `r`); config is written only by the operator,
the same user-authored/agent-authored split that is the floor's security boundary (Part 2 §2). (bareguard-prd.md:1026-1055)

### 23.4 Deny by absence, loudly

An **unlisted tool**, **unlisted command**, or **unlisted agent** is denied — never asked,
never guessed. An unlisted agent gets `---`: it starts, but every action denies. The deny is a
structured in-band refusal that names the fix: `policy_denied rwx.unlisted: "npm run build" is
not in the rwx tools map — an operator must add it to bareguard.rwx.json as r, w or x`. The
operator edits the **committed file** later, calmly, not mid-run. **Since 0.18.0, a harness may
separately `gate.add()` rows mid-run into the gate's own in-memory tools map for spec-less sites
the operator never listed — tighten-only, never a write to the committed file (§23.21).**
(bareguard-prd.md:1057-1064)

### 23.5 Enforcement — two places, both required

(1) **hide**: the harness hands the model only tools whose letter the agent holds
(`gate.allows()` per tool; bareagent's `wireGate.filterTools` already does this loop — per the
handover, not re-verified here); (2) **deny backstop**: `gate.check` denies an action whose
letter the agent lacks, because a model can still call a hidden tool by name. The model never
sees or handles the grant, so prompt injection cannot widen it. The rwx check runs where the
allowlist check would; everything else in the eval (fs scopes, `net`, content patterns,
`flags`, budget, secrets redaction) runs unchanged on top. The audit line carries the letter. (bareguard-prd.md:1066-1074)

### 23.6 Bash in rwx mode — two rules only

(1) a command matches on its **leading word(s)** (`git status …` matches `"git status"`;
longest listed prefix wins); (2) **joined commands** (`;` `|` `&&` `||` `$(…)` backticks,
redirects — `>` `>>` `<` included, closed by the POC per §23.14) are **denied unless listed
exactly**. Readers that can run other programs (`less`, `vim`, `find -exec`, `awk`, `xargs`,
`env`) are **left out of the starter file**; an operator adds them knowingly. The `bash` action
type itself defaults to `x` in the starter file's `tools` map for agents not using the
per-command list. (bareguard-prd.md:1076-1084)

**0.19.1 follow-up:** rule (1)'s boundary is ASCII **space only**
(`cmd === key || cmd.startsWith(key + " ")`) — deliberately NOT the space-or-tab
`startsWithWordBoundary` helper `bash.allow` uses. A shared-helper migration was tried and
reverted before shipping: that helper's "prefix already ends in whitespace" shortcut let a
trailing-space key (e.g. `{"rm ": "x"}`) match far more commands than the tab-only gap it was
meant to close. A tab-separated command (`"git\tstatus"`) therefore still denies `rwx.unlisted`
— a documented, fail-safe over-deny, not a leak. A blank or whitespace-only `rwx.bash` key now
throws at `Gate` construction (`matchBash` treats `""` as a prefix every command starts with,
which would otherwise grant its letter to any command with a leading space); `rwx.tools`/
`rwx.agents` are unaffected, since both match by exact identity, never a prefix.

### 23.7 Letters never go inside a tool

One action type = one letter. A tool mixing safe and dangerous calls takes its **worst**
letter. Finer control is **ask/deny, not letters**: split the tool into separate action types
(`git.status` r / `git.commit` w / `git.push` x — preferred), `flags` on a field value
(`flags: { subcommand: { push: "ask" } }`), or `tools.denyArgPatterns`. Reason: an agent
holding even one part of a tool is handed the whole tool, so a per-part letter stops meaning
"what it can touch." (bareguard-prd.md:1086-1093)

### 23.8 Ask is a separate knob

Letters decide what an agent **gets**; `flags` decides what **asks first**. `x` does **not**
auto-ask — asking a human to approve commands they cannot read is theater that trains
click-through. **`bash.classify` belongs to allowlist mode**: setting `bash.classify: true` in
rwx mode is a construct-time throw (it would look like protection without being any). It stays
shipped, off by default, for allowlist users (multis consumes it). The answer to "the human
can't judge the command" is **make mistakes cheap, don't ask more**: few letters per agent, `w`
kept genuinely undoable (git / a copy / tight `fs.writeScope`), `x` granted rarely and
deliberately ahead of time, budget caps against repetition — fence the blast radius (Part 2
intent-drift framing). (bareguard-prd.md:1095-1105)

*Since ruling #70 (§23.22):* an operator may opt in, per letter, to a human ask instead of a flat
`rwx.denied` for a listed letter the agent does not hold (`rwx.askUnheld`, default `[]`). The
default stands: `x` never auto-asks.

### 23.9 Delegation

**Attenuate only** — a child's letters are `min(what the parent requested for it, what the
parent holds)`; a child can never outgrow its parent, so an `r-x` manager can only create `r--`
helpers and cannot launder `w` through a child. `spawn` gets **no letter of its own**: it is as
risky as the letters it hands down (an `r--` agent spawning `r--` helpers stays `r--`). Fan-out
stays bounded by the shipped `limits.maxDepth`/`maxChildren`/`spawn.ratePerMinute`. Rejected:
`spawn` = `x` (every agent with helpers reads as dangerous; the fleet scan stops working). (bareguard-prd.md:1107-1114)

### 23.10 Count caps

"rw, but at most N writes" = the shipped `budget.resources` cap-map keyed by letter
(`budget: { resources: { w: 20 } }`), kept **separate from the letter string** (`rw-` +
`{ w: 20 }`, not `rw+20`). The budget is shared across the run family, so N is the family's
total, not N per helper. New surface: the gate accrues the letter count itself in rwx mode
instead of relying on the caller's `result.counts`. (bareguard-prd.md:1116-1122)

### 23.11 Who assigns the letters

**The operator, in the file's `agents` map.** The harness that creates the agent (bareagent or
anyone's loop) passes the agent's **name**; bareguard looks it up. bareagent change = one
option plus passing the clamped letters to children on spawn — **not a new bareagent
primitive**; the concept (tags, check, clamp, audit letter) lives in bareguard (§23.17). (bareguard-prd.md:1124-1129)

### 23.12 Alignment with rwxmap

rwxmap is a **separate project**: an offline labeller that reads an OpenAPI spec or MCP tool
list and emits one row per operation with `class` (r/w/x), `destructive`, and `evidence`
(`list` = matched a frozen word list, `floor` = only the HTTP method decided). It does not run
inside bareguard and bareguard does not depend on it.

- Both projects now use the same four-line definition, §23.1, as their shared D87 (2026-09-22).
  letter = class, so **no conversion** between the two vocabularies.
- rwxmap gains an offline exporter: spec → a DRAFT `tools` section of `bareguard.rwx.json`,
  keyed by **operationId** (never method+path), letters only.
- `evidence` and `destructive` **never** enter `bareguard.rwx.json`; they ride a sidecar review
  report instead.
- `floor` PUT/PATCH rows are **omitted** from the draft so bareguard's deny-by-absence (§23.4)
  forces a human decision; `floor` DELETE rows are exported as `x`.
- The exporter emits only the `tools` section, never the `agents` map — grants stay hand-written
  by the operator (§23.11).
- A human reviews the sidecar, adds letters for the omitted rows, and commits the file. Nothing
  writes `bareguard.rwx.json` at runtime (§23.3, §23.4).
- bareguard has **no `destructive` axis**: "r-x but never delete" is expressed as an `r-x`
  grant plus a `flags` deny on the delete action type — the same tools-vs-content /
  ask-vs-letters separation as §23.7/§23.8, not a new primitive.

Exporter contract, answered for rwxmap on 2026-09-22 (bareguard side, spec not yet shipped):

- A `tools` entry's value is a **bare one-letter string** (`"r"`/`"w"`/`"x"`). Three letters are
  an agent GRANT only; an object-valued entry is a config-shape error (§23.3).
- The exporter **never** emits `flags`. Denial is the operator's call at grant time; emitting it
  from a spec would put an agent-authored rule in operator config, crossing the authorship line
  (Part 2 §2). The sidecar MAY list `destructive: true` rows as a clearly-labelled suggestion.
- bareguard **does not namespace keys**: a `tools` key is matched literally against the action's
  `type`. The exporter emits `<vendor>.<operationId>` with a dot, matching the existing
  `github.create_pr`/`fetch.get` convention; the dot is an ordinary character (no nesting, no
  wildcards, no prefix match). The `bash` map is the only place with prefix semantics (§23.6).
- The sidecar is **human-facing only** — bareguard never reads it. "What's missing" is already
  in-band: an unlisted tool denies with `rwx.unlisted` naming the fix (§23.4).
  (bareguard-prd.md:1131-1167)

### 23.13 Implementation decisions (approved by hamr, 2026-09-22)

Six decisions, approved alongside the POC evidence in §23.14, closing all but two of the open
questions the POC was scoped to answer (§23.18):

1. **Quote-aware metachar scan.** Today's POC denies `git commit -m "fix (typo)"` because the
   joiner regex matches inside quotes. Fix: skip over quoted spans — single-quoted text is
   fully literal; **inside double quotes**, `$( )`, `` ` `` and `$VAR` still count as dangerous
   (hamr: "double quote gets blocked"). Needs adversarial testing (nested/escaped quotes,
   unterminated quotes) before it ships — the bash-matching module has ReDoS history, so any
   new regex is re-timed per the antigen on unvalidated new patterns.
2. **Child letters travel on the same channel as spawn depth** (`config.spawnDepth` /
   `BAREGUARD_SPAWN_DEPTH` equivalent, per §9's existing multi-agent stitching); the clamp
   (§23.9) runs in the **parent's** gate at spawn time; a child never verifies its own letters.
3. **`fetch` is split by action type** (`fetch.get` r, `fetch.post` w or x) rather than gaining
   a second axis — tag-by-action-type, consistent with §23.7. Make this explicit in
   `bareguard.context.md` too, once shipped.
   **SECURITY FIX (0.18.0):** shipping this decision as `fetch.get`/`fetch.post` action types
   exposed a pre-existing `net` bug — `netCheck` gated on the literal string `action.type ===
   "fetch"`, so neither split type (nor `<vendor>.<operationId>` from §23.12, nor a spec-less
   `<host>.<METHOD> <path>` key from §23.21) ever ran `net.allowDomains`/`net.denyPrivateIps`.
   Fixed by gating `net` on **URL presence** (`action.url`/`action.args.url`) instead of on
   `action.type`. The harness contract for every rwx web-call shape: put the URL the harness
   will actually fetch in `url` (or `args.url`) — a URL carried in any other field is not
   checked. Shipped in 0.18.0; see CHANGELOG [0.18.0].
4. **bareguard takes the parsed object, never a file path** — all config is a JS object today
   (per §10's public API); the caller does the file I/O. bareguard does not gain its own
   settings-file loader by this decision (see the open question at §23.18).
5. **Option-hidden writes are a stated known limit, not a bug** (§23.16 item 5): `git
   diff --output=`, `sed -i`, `tar -x`, `curl -o`, `find -delete`. No flag parser is built. The
   shipped starter file must not tag such commands `r`.
6. **A starter `bareguard.rwx.json` ships**, drafted for hamr's review before release; note
   explicitly in it that `sed` cannot be tagged `r` (decision 5). (bareguard-prd.md:1169-1193)

### 23.14 POC evidence

`harness-code-mode/rwx-poc.md` (throwaway, on `main`, never shipped — wraps the real `Gate`
from outside through its public `tools.allowlist` surface only, no `src/` change). E-rwx-1
through E-rwx-5 (§23's POC plan, unchanged from the candidate write-up) all pass green. The
POC's first pass had left a **redirect hole** (`>`, `>>`, `<` not in the joined-command
metacharacter set); this was found and closed before the evidence above was accepted — `cat
a >> b` and similar now deny under `rwx.joined`. Usability measurement: **27 real commands**
under an `rw-` agent — **15 allowed, 12 denied** — split **4** quote/metachar false denies
(including *both* `git commit -m "..."` attempts, the case decision 1 above fixes), **7**
starter-file gaps (an unlisted command, not a false deny), **1** correct deny (a genuine pipe).
The retracted claim from the first POC pass — "core loop never blocked" — does not appear
here; the 4 false denies are real and are what decision 1 (§23.13) is for. (bareguard-prd.md:1195-1207)

### 23.15 Rejected alternatives (don't re-litigate)

**Runtime HITL for unlisted commands** ("ask the human r/w/x, remember the answer") — a leak
by design: click-through fatigue approves the one bad new command down the line; **ordered
ladder** `r<w<x` — hides grants and can't express `r-x`/`-w-`; **`x` = delegate** (the
handover's meaning) — delegation is already bounded by attenuation + spawn limits; **tags on
the tool definition** — tool-author-written; **untagged = `x`** (the handover's default) —
would hand every unknown tool to `rwx` agents; untagged = nobody; **rwx layered on the
allowlist** — two lists that must agree; **deriving letters from `bash.classify`** — it is a
*danger* list that fails open (unmatched = "safe"), backwards for granting; **letters per part
of a tool**. (bareguard-prd.md:1209-1219)

### 23.16 Known limits (state in the docs when built)

(1) **a tool can change behind its name** — an MCP server update can turn a read tool into a
write tool; the tag trusts the name. (2) **an `r` tool can still have effects** — some "reads"
trigger things, and read + network can exfiltrate; `net` domain limits and `secrets` stay on.
(3) **"reversible" is operator judgment** — a wrong `w` hides an `x`. (4) **binds only agents
running through our gate** — a remote agent's internals are one tool call. (5) **bash
leading-word matching is not a parser** — `cat` is `r` but reads any path (bash args are not
under `fs.readScope`, a pre-existing bash limit); the joined-command deny is the main guard;
option-hidden writes (`sed -i`, `tar -x`, `curl -o`, `find -delete`, `git diff --output=`) are
this same limit's sharpest edge (§23.13 decision 5) — no flag parser is built, and the starter
file must not tag such commands `r`. (6) **it is 1.0 surface** — see §23.17. (7) **`git status`
is tagged `r` as a deliberate, documented exception, not an oversight** — the bare command
rewrites `.git/index` (git-status(1) OUTPUT: "Writing out the updated index is an optimization
that isn't strictly necessary"), the same bare-command-write class that makes `git fetch` `w`.
hamr's call (2026-09-24): kept `r` because it is the single most common read an agent performs
and the write is an internal, in-repo, reversible index cache invisible to the work product; an
operator who wants strictness retags it `w`. Recorded in the starter file's own `_notes`, in
this doc, and in the starter-file regression test. (bareguard-prd.md:1221-1239)

### 23.17 Status and the 1.0 surface

rwx moved from a parked candidate to an **approved feature** (hamr, 2026-09-22); target
release is a new minor, **0.17.0**. Once shipped, the `rwx` config keys, the
`bareguard.rwx.json` file format, the `rwx.*` rule strings (e.g. `rwx.unlisted`, `rwx.joined`),
and the audit letter all **join the 1.0 SemVer surface** (Future features / SemVer-surface
list) alongside the rest of §19's list. Downstream: **bareagent** must pass the agent's
**name** and the clamped letters to its children on spawn (§23.9, §23.11) — this is a bareagent
change, not a new bareagent primitive. Shipped-in-0.18.0 additions to this surface — `gate.add`,
the `rwx.added`/`rwx.add_rejected` phases, the `rwx.tightened` deny rule, and the 10,000-entry
size cap — are tracked separately in §23.21.

### 23.18 Open questions (remaining open)

The POC's original five open questions are narrowed to two by the decisions in §23.13 (the
trusted channel for a child's letters, bash edge forms, and the `fetch` split are settled):

1. Whether bareguard ever ships its own settings-file **loader** helper, versus always taking
   the parsed object and leaving file I/O to the caller (§23.13 decision 4 settles *what*
   bareguard accepts today; whether a convenience loader is ever added is still open).
2. How the starter file is **versioned** as bareguard's own curated defaults change underneath
   an operator's edited copy. See also §23.21 for the `add()` shape (built, 0.18.0). (bareguard-prd.md:1251-1260)

### 23.19 Origin / relation

bareagent "agent-as-MCP" exploration (2026-09-21, parked — MCP Tasks give a handle, not
control); letter meanings and every settled item above decided with hamr in the bareguard
session of 2026-09-21, approved as a feature 2026-09-22. Relates to Part 2 §6.6 (reversibility
by type), §16 MCP governance (`gate.allows` as ergonomics), §19 0.8 (`bash.classify`
best-effort framing). (bareguard-prd.md:1262-1268)

### 23.20 Marker-carrying entries + `rwx.askOn` (D103, settled with rwxmap, 2026-09-24)

**Settled with the rwxmap project's D103 (2026-09-24), superseding §23.12's "a `tools` entry's
value is a bare one-letter string … an object-valued entry is a config-shape error" and its
"`floor` PUT/PATCH rows are omitted from the draft."** A `tools`/`bash` map entry is now
**either** the bare letter string (unchanged, forever legal, the HUMAN-WRITTEN form) **or** an
object `{ letter, marker }`, where `marker` is exactly `tight` | `loose` | `settled` — not
"strict." Any other object key is ignored: rwxmap's `evidence` field (`list`/`floor`, §23.12)
never enters `bareguard.rwx.json`, the same boundary that already kept `destructive` out. A
malformed entry — missing/non-string `letter`, a `letter` not one of r/w/x, or a value that is
neither a string nor a plain object — is a fail-closed `rwx.invalid` deny at read time (the
same `<key>.invalid` family as every other rwx guard), not a throw mid-`check()`; the same
shape error throws at construct time, earlier and non-TOCTOU. The marker can only **tighten**:
it never grants a letter a bare `rwx.denied` would still deny, never skips a deny, and never
turns a deny into an ask or an allow. A new opt-in `rwx.askOn` knob — `"none"` (default,
byte-identical to every prior release) or `"loose"` — asks via the existing `humanChannel`, at
the same step-5 slot rwx already occupies, when the matched entry's marker is `loose`; the
letter is still required, so an agent lacking the letter still denies unchanged. A missing or
unrecognized marker string on an object entry normalizes to `loose` (typo-safety: it asks
rather than silently sailing through as `tight`/`settled` would). `tight` and `settled` never
ask — measured against rwxmap's own tuning pool, the `tight` bucket contains zero too-loose
rows, so asking on it would cost asks and catch nothing.

**`settled` is not a signed or confirmed state — it is a residual.** rwxmap derives it
mechanically as "neither tight nor loose": 55.0% of the tuning pool's rows, of which 3999 are
pure method-floor guesses (§23.12's `evidence: "floor"`), with a measured residual of 0.6%
too-loose (27 of 4603 rows). Document this, in this PRD's own voice, as **"nothing flagged,
~0.6% residual" — never as confirmation.** No human reviewed a `settled` row before rwxmap
emitted it; no provider signed it. A genuinely human-confirmed state would be a **fourth**
marker value, written by a human only after export and review — rwxmap does not have one, and
never emits one. Do not read `settled` as safer than `loose`; it is merely *unflagged*.

**Published marker-bucket numbers, rwxmap's 8376-row tuning pool** (bareguard never re-derives
or re-validates these — they ride here as the exporter's own stated accuracy, exactly as
rwxmap reported them, 2026-09-24): `tight` n=2116 (25.3%) — exact 28.0%, too-loose 0.0%,
too-tight 72.0%. `loose` n=1657 (19.8%) — exact 96.6%, too-loose 3.3% (55 rows), too-tight
0.1%. `settled` n=4603 (55.0%) — exact 98.5%, too-loose 0.6% (27 rows), too-tight 0.9%. Whole
pool: 1.0% too-loose, 18.7% too-tight. On rwxmap's **burned** M3 exam (cloudflare/pagerduty/
sentry, 4279 unseen rows, scored once, never re-tuned against): 82.3% exact / 0.8% too-loose /
16.9% too-tight with the mechanical exporter alone, and 93.0% / 0.5% / 6.5% with rwxmap's
optional Jev tier layered on top.

**A generated `bareguard.rwx.json` (or draft `tools` section) is a mechanical STARTING POINT,
not a conformance standard — the same status as an MCP tool-description hint: a suggestion the
consumer weighs, not a claim the consumer trusts by default.** State the residual risk loudly
in the operator-facing docs rather than engineering it away with a fourth "trust me" marker.

**The boundary, restated and still load-bearing:** bareguard never runs rwxmap and never depends
on it, at build time or at runtime — nothing in `src/` imports it, calls it, or checks for its
presence. The consumer runs rwxmap **offline**, reviews its output (including every `settled`
row, per the residual above), and commits the result as an ordinary, human-reviewed
`bareguard.rwx.json`. bareguard reads only what the operator committed — a marker on a row is
data the operator chose to keep, never a signal bareguard goes looking for elsewhere. (Planned
0.18.0: for spec-less sites a harness may `add()` rwxmap letters mid-run that no operator
committed or reviewed, tighten-only; the no-dependency half of this boundary is unchanged —
§23.21.)
(bareguard-prd.md:1270-1326)

### 23.21 Runtime `add()` for spec-less sites (BUILT 0.18.0 — hamr, 2026-09-25/26; settled with rwxmap)

**Built in `src/` and shipped in 0.18.0 (see CHANGELOG.md [0.18.0]).**

**Why.** An agent that visits websites (e.g. a flight-search agent) meets sites the operator
never listed. The harness — never the agent — fetches each site's API spec and runs rwxmap
offline-style at run time; rwxmap's letters are accepted as-is (the agreed deal: ~1% too-loose,
no human review step). When a site has **no** spec, letters arrive one request at a time,
mid-run. Today the only way to change the tools map is to mutate the object the gate holds a
live reference to (`src/gate.js`), which §23.3 forbids. `add()` replaces that with one
narrow, tighten-only operation.

**Flow (rwxmap + harness side, recorded for context — bareguard owns none of it):**

1. On a new site the harness MUST ask rwxmap for a spec first (forced; no skip to per-request).
2. Spec found → rwxmap classifies every operation → harness calls `add(all)`.
3. No spec (cached as "no spec"), or a request matching no spec operation → before each call
   the harness runs rwxmap's `classifyRow({method, path})` and calls `add(one)`.
4. rwxmap owns a cache: 30-day TTL, keyed by spec URL + content hash + rwxmap version + Jev
   model id; "no spec here" results are cached too.
5. The harness depends on rwxmap (npm). **bareguard never does** (§23.12, §23.20 boundary
   unchanged). The spec fetch belongs to the harness and is never reachable by the agent.

**The primitive — `gate.add(entries)`, bareguard's part:**

- Takes 1..n `tools` entries: `{ key: "r" | {letter, marker} }`. Startup load and one mid-run
  request use the same code path.
- **Tighten-only, letter AND marker.** A new key is added. An existing key — **including a
  hand-written one** — can only go stricter: the letter can only rise (`r` < `w` < `x`), and
  an entry currently marked `"loose"` can only move to another `"loose"` entry — never to
  `"tight"`/`"settled"`, and never to a bare letter string either, because a bare letter
  normalizes to `marker: null` (a state distinct from `"loose"`, confirmed against
  `src/primitives/rwx.js`'s `normalizeEntry`), not to `"loose"`. `"tight"` <-> `"settled"`
  moves are unrestricted (neither ever asks). A missing/unrecognized marker string on an
  object entry still normalizes to `"loose"` per §23.20, so a `"loose"` -> `{marker: <typo>}`
  move is `"loose"` -> `"loose"`, not a violation. An add never loosens a key by either axis.
- **Tools map only.** The `bash` map, `agents`, and grants are out of reach. The grant stays the
  ceiling: nothing added can exceed what the human granted.
- **Validated exactly as at construct time** (bare letter or `{letter, marker}`, §23.20), over
  the batch's own entries only — not the whole map (delta validation; `assertRwxConfig` has no
  cross-key rule, so this matches whole-map validation exactly per entry while keeping `add()`
  independent of the tools map's total size). A bad entry throws. **All-or-nothing:** the
  whole batch lands or none of it does.
- **Size cap: 10,000 entries on the tools map.** `add()` itself is the only cap check: it
  refuses (throws, nothing lands) when the batch would push the map past 10,000 entries;
  landing exactly at 10,000 is fine, only crossing it refuses. There is no separate
  gate-wide "every `check()` denies past the cap" state — the only way the map grows is
  through `add()`, so that would be unreachable.
- **Audited on success, and audited loudly on rejection.** Every landed add writes an audit
  line, new phase `rwx.added` (key, letter, marker), so every allowed key traces back to
  either the committed file or a logged add. Every REJECTED add — bad shape, a tighten-only
  violation, or over the cap — writes an audit line too, new phase `rwx.add_rejected`
  (reason, the batch's attempted keys), before throwing. This is the default; there is no
  silent-reject mode.
- **An audit WRITE failure propagates (repo rule), audit-lines-first.** `add()` writes every
  `rwx.added` line for the batch BEFORE mutating the live tools map, not after — if a write
  throws partway through (disk full, an unwritable path), nothing has been mutated yet, so
  the whole batch fails closed and `_addGeneration` is left unbumped, consistent with
  nothing having landed. The one residual this leaves is deliberately in the SAFE direction:
  an earlier key in the same batch may already have a real `rwx.added` line on disk
  describing a key that ultimately never landed ("logged but not landed") — never the
  reverse. This is preferred over mutate-then-roll-back-on-failure, which produces the same
  residual (a stray `rwx.added` line for a reverted key) plus a rollback path that itself
  must never partially fail. Logged-but-not-landed is safe because `check()`/`rwxCheck` only
  ever consult the live tools map, never the audit log, so a stray line grants nothing;
  landed-but-not-logged — a real, usable capability with no audit trail — is the one thing
  "every allowed key traces back to a logged add" forbids, and audit-first structurally
  cannot produce it. The `rwx.add_rejected` write itself is not specially guarded either — if
  IT throws (the audit sink is fully down), that exception propagates in its place, which
  still satisfies "propagates," though the caller then sees the audit failure's message
  rather than the original rejection reason.
- **`add()` is serialized on the gate's ONE ordering lock** (`_withLock`/`this._gateLock` —
  see the "check and audit in the same logical order" design below; this replaced an
  `add()`-only queue, `_addQueue`, once `check()`'s own final commit needed the same
  exclusion). `add()`'s whole `_addOnce` — validate, write every `rwx.added` line, mutate —
  runs inside it, one call at a time, in call order; a rejected call never wedges the lock
  for whatever comes after it (the lock's own release always runs, success or throw).
- **`add()`'s tools-map KEY joins the audit redactor and the per-field byte re-bound.**
  `rwx.added`'s `key` and `rwx.add_rejected`'s `keys` are caller-controlled and unbounded at
  the source (a spec-less site's rwxmap-minted key can itself carry a query-string token),
  same class as `reason`/`aid` — added to `LINE_FIELDS` in `src/primitives/audit.js` so both
  passes that already exist for every other caller-controlled field (secrets redaction, and
  the oversize-line per-field clip) cover them too, rather than adding a third, one-off
  mechanism. The overall MAX_LINE_BYTES line cap was already structurally guaranteed before
  this — the pre-existing last-resort `scalarOnlyLine` fallback clips every scalar field
  (`key` included) to 120 bytes regardless — so this change's real, load-bearing effect is
  the REDACTION `key`/`keys` previously had none of, not the byte bound itself. Thrown
  `Error` messages from a rejected `add()` were already clipped via the existing `clipKey`
  helper (`src/primitives/rwx.js`), unrelated to this addition.
- **The gate copies the rwx config at construct** and `add()` mutates that private copy — this
  also closes today's live link to the caller's object.
- **check()/add() race — "check and audit in the same logical order."** The settled design,
  after three iterations each closed one gap and (twice) opened another; PRD history is kept
  brief here on purpose — see CHANGELOG.md's `[0.18.0]` entries for the blow-by-blow if
  needed.

  **The invariant.** The audit log's line order is the TRUE order. `check()`'s ONE final
  audit line per `aid` (whichever of terminal-allow, terminal-deny, human-allow, human-deny,
  a halt/timeout deny, or topup-as-allow it is) and every `add()`'s `rwx.added` line(s) are
  totally ordered against each other; a final ALLOW line is always valid against the tools
  map as of its position in the log.

  **How.** ONE gate-wide ordering lock (`_withLock`) is shared by `add()` (above) and by
  `check()`'s single commit helper, `_commitDecision` — called by EVERY exit from `check()`,
  not just the ones that used to carry the old `rwxTightenedCheck` re-check. Inside the lock,
  and only when the candidate decision is `"allow"`, `_commitDecision` compares the matched
  tools-map entry against a snapshot (`raceSnapshot`) taken in the exact same synchronous
  tick `rwxCheck` read the map at rwx's step 5 inside `_stepEval` — an out-parameter, mutated
  in place there, never shared instance state (`check()` calls run concurrently). When step 5
  does not run an iteration (an earlier step — `flags`/`content` — already decided),
  `check()`'s own conservative default (the generation + matched entry at the very top of
  the iteration, before `_stepEval` runs) is what's compared instead. Unchanged (fast path:
  one integer generation compare) → commits as given. Changed → a fresh `rwxCheck`; any
  non-allow result DOWNGRADES the decision to a NEW `rwx.tightened` deny — `decision` itself
  is never mutated, and nothing is emitted before this decides. Exactly ONE audit line is
  then written, inside the same locked section, reflecting whichever decision is final —
  never the original allow followed by a correction. Because `add()`'s own mutation only
  ever happens inside the same lock, the compare and the write can never be interleaved with
  a concurrent `add()`: whichever of the two acquires the lock first is unambiguously first,
  and the loser's effects land strictly after.

  **Why this replaced three earlier attempts, briefly:** (1) a global `_addGeneration`-only
  compare false-denied on any unrelated concurrent `add()`; (2) moving the snapshot to
  "immediately before the human wait" missed that `_stepEval`'s own rate-check awaits could
  already be stale by then; (3) moving it to "immediately before dispatching to humanChannel"
  overcorrected — it absorbed a tighten landing between step 5's read and the dispatch as if
  it were the ORIGINAL state, silently allowing a stale approval through; and the pre-lock
  version of the fix, even once the snapshot was correctly anchored to step 5, still let an
  `add()` land during a commit's own audit-line WRITE (the terminal path and, separately, the
  human-allow path each had this hole found independently) — since two SEPARATE decisions
  (compare, then write) with no lock between them is exactly the shape a race exploits. Only
  making "compare-then-write" one atomic, lock-protected unit — covering every exit from
  `check()`, not a subset — closes the whole class at once, verified by a randomized
  property test (`test/rwx-add.test.js`) that replays the audit log and checks every final
  allow line against the tools map reconstructed at that log position.

  **Verified, not merely reasoned:** the earlier over-count consequence (a stale
  allow-then-tightened-deny pair for one `aid` made `spawn`/`defer`-rate primitives, which
  scan the log for `decision === "allow"` lines, count a denied action as allowed) is closed
  structurally by "exactly one line, decided before any line is written" — there is no
  intermediate "allow" line left in the log for a rate check to ever see.
- Callable from harness code only. Holds structurally: the agent only sends actions and never
  holds gate methods.
- **`add()` rejects once the gate is `terminate()`d, found by debrief.** Checked first thing
  inside `_addOnce` (the same convention `_haltCheck()` uses for `this.terminated`), at
  EXECUTION time — after the ordering lock, not before it — so an `add()` that was
  already waiting in the queue when `terminate()` ran is rejected too, not just one called
  afterward: "terminated" means nothing more lands, full stop, regardless of when it was
  queued. An `add()` already PAST that check line when `terminate()` runs is unaffected (no
  retroactive rollback — it was already committed). Audited `rwx.add_rejected` and thrown
  like every other rejection; nothing lands. Deliberately narrow: a budget-halt state
  (`this.budget.check()`) is NOT checked here — nothing about growing the tools map is
  conditional on the cost/token axis, and `add()` spends no budget itself, so it stays
  allowed under a halt unless a clearer reason to deny it turns up later.
- **Built:** §23.3 ("Never written to at runtime") and §23.4 ("edits the file later, not
  mid-run") now read: **the committed file is never written at runtime; the harness may
  `gate.add()` to the gate's in-memory map, tighten-only.**

**Settled (hamr, 2026-09-26), on top of the shape above — built as described, with one further
sharpening on item 5 below (see the check()/add() race bullet above):**

1. **Cap enforcement is add()-only.** No gate-wide poisoned-past-cap state; `add()` refusing
   before landing a batch is the entire fail-closed behavior.
2. **Rejected add is audited loudly by default.** New phase `rwx.add_rejected` (reason, keys
   attempted), always, on every thrown `add()` — not an opt-in wrapper.
3. **Cap = 10,000.** `add()` validates only the batch's own new entries (delta), not the whole
   map, while still matching construct-time acceptance/rejection exactly per entry — proven
   in the POC by reading `assertRwxConfig` and confirming it has no cross-key rule. This keeps
   `add()`'s cost independent of the tools map's size (POC measurement: whole-map validation
   scaled ~200x from a 10-key to a 10,000-key map; delta validation scaled ~20-28x over the
   same range, the residual coming from re-validating the small, fixed-size `agents`/`bash`
   sections, not the tools map).
4. **The marker is tighten-only too**, per the bullet above — closes a gap the original POC
   pass had flagged as escalated (a same-letter marker downgrade was previously unexamined).
5. **The check()/add() race is fixed**, per the bullet above — closes a hole the original POC
   pass had not yet identified: an `add()` landing while a `check()` awaits a human decision
   could otherwise let a stale, since-tightened read ride a human "allow" through to a
   decision the current grant no longer supports.

**Keys for requests without a spec (rwxmap owns the format):**

- Spec'd operations stay `<vendor>.<operationId>` (§23.12).
- Spec-less requests use `<host>.<METHOD> <normalized path>`, e.g.
  `api.example.com.POST /v1/orders/{id}`.
- rwxmap exports **one normalizer function** and is the **only writer** of that key; the harness
  never builds it by hand. Normalizing drops the query string and turns id segments into `{id}`
  (best guess, documented: all-digit segments, UUIDs, long hex strings).
- bareguard matches `action.type` literally, as always, so the harness must set the action's
  `type` to that key (bareguard's own raw-fetch convention, `fetch.get`/`fetch.post`, carries
  the URL in a field, not the type). **`net` gates on that field, not on `type`** (0.18.0 fix,
  see CHANGELOG): put the URL the harness will actually fetch in `url` (or `args.url`) on the
  action so `net.allowDomains`/`net.denyPrivateIps` run — a spec-less key alone does not exempt
  the action from `net`, and a URL carried anywhere else is not checked.

**Known property of spec-less sites (accepted; stated here now that `gate.add()` is built):** in
per-request mode the agent chooses the method and URL that `classifyRow` sees, and every GET
floors to `r`. So an `r--` agent can reach any GET. The only case that slips is a site whose
GETs change state — the same GET-floor leak already accepted under "we take rwxmap's letter."
rwxmap measured the cost of losing the spec as exactness only: on its unseen 4279-row exam,
too-loose stays 0.8% for full spec, method+path, and method alone; exact goes 82.3% → 81.9% →
81.1%, all of the difference in the too-tight direction (rwxmap's numbers, not re-derived here).
bareguard itself never runs `classifyRow` or sees a spec — this property lives entirely on the
harness/rwxmap side of the boundary (§23.20); it is recorded here only so the same "GET floors
to r" leak already accepted for the committed-file case is not mistaken for something new.

**Two follow-ons (hamr, 2026-09-27), surfaced by the rwx-e2e bench's own "things that felt
wrong" findings against the shipped `add()` (harness-code-mode/rwx-e2e.md):**

- **`gate.rwxTools()` — the read side of `add()`'s write** (bench finding #1: `add()` was the
  only *write* path onto `rwx.tools`, with no corresponding *read* path other than reaching
  into the private `gate.cfg.rwx.tools`). Returns a DECOUPLED deep copy of the gate's current
  `rwx.tools` map — mutating the returned object, at any depth, can never affect the gate's
  live decisions or a future `check()`/`add()` — or `null` when the gate has no `rwx` config
  at all (the sentinel for "not in rwx mode"). Exposes only the tools map; `bash`, `agents`,
  and the agent's own grant stay unreachable through it. Not a `@when`-tagged, separately
  manifested primitive — same documentation treatment `check()`/`record()`/`add()` already
  have as plain methods on the one `Gate` primitive.
- **`addToGates(gates, entries)` — fan one learned batch out to a fleet in one call** (bench
  finding #3: one `Gate` per agent identity meant a harness that learns something about a
  shared site has to fan `gate.add()` out to every gate in the fleet by hand, with no built-in
  "add to every gate for this operator's fleet" call). **Not all-or-nothing across gates** —
  each gate gets its own fully independent `add()` call (own lock, tighten-only check, cap,
  audit line); every gate is attempted even if an earlier one throws, and a gate that rejects
  simply stays at its own stricter existing state (fail-closed, correct — not a bug). On full
  success, resolves to a per-gate summary; if one or more gates rejected, throws ONE
  `AggregateError` naming every failing gate (`.errors`/`.message`/`.failures`) — the other
  gates' adds still land. `gates` must be a non-empty array of DISTINCT `Gate` instances (a
  duplicate is rejected outright, conservatively); `entries` is read EXACTLY ONCE (the same
  own-props-only, hostile-getter-safe copy `add()` itself uses) and the identical snapshot is
  handed to every gate — no gate re-reads the caller's raw object. Pure orchestration over the
  existing `add()` primitive (no new admission decision of its own), so it is exported but not
  itself manifested in `primitives.json`.

The bench's separate finding #2 (`gate.audit.readAll()` "not part of the exported public API
... reachable only via `gate.audit`, ... not documented as a stable surface") was FIRST closed,
in the same session, as a documentation-only fix: `gate.audit` is, and always was, a public
instance property, so the fix was to document `gate.audit.readAll()` — and `gate.audit.entries`
for fileless mode — as the blessed replay path. A later debrief on THIS project's own fix found
that framing incomplete, not wrong about reachability: `gate.audit` is the LIVE `Audit`
instance, and `Audit` carries a public `emit()` — any caller holding a `Gate` reference could
already write an arbitrary line straight onto the log (e.g. a forged `rwx.added` entry that
never went through `add()`'s own tighten-only validation), and `readAll()` would hand that line
back indistinguishably from a real one. Blessing `gate.audit.readAll()` as THE replay path
therefore blessed a path that could return forged data.

Closed by adding **`gate.readAudit()`** — a plain instance method (the same documentation shape
`check()`/`record()`/`add()`/`rwxTools()` already have; not a separate `primitives.json` entry)
that returns a DECOUPLED copy of every audit line, in both file and fileless mode. This does
NOT close the write path — `gate.audit` is unchanged, still public, still carries `emit()`, and
code that already holds a `Gate` reference remains trusted the same way `add()` itself trusts
its caller (the audit log records what the GATE did; it was never meant to be tamper-evident
against code that already has gate access, only against a caller with no such access).
`readAudit()` simply hands out no write capability of its own, so a caller that only ever calls
it can read the log back but can never forge a line through it. `gate.audit.readAll()`
continues to work exactly as before (additive, not a removal) but is no longer the DOCUMENTED
path; `readAudit()` is.

A related fix in the same debrief, to `addToGates` itself: it previously accepted a gate only
via `instanceof Gate`, which fails for a genuine `Gate` instance constructed from a SECOND copy
of `bareguard` in the same process (e.g. two dependencies of a fleet-managing app each pulling
their own install) — wrongly rejecting a real gate, and since `addToGates` validates every
element before touching any of them, that one unrecognized gate silently starved the WHOLE
fleet, not just itself. Fixed by branding `Gate` with the global-registry symbol
`Symbol.for("bareguard.Gate")` (stamped non-enumerable in the constructor) and accepting any
object carrying that brand plus a callable `add` — `Symbol.for` resolves to the identical
symbol across separate module copies, which is exactly the property `instanceof` lacks.
Duplicate-instance rejection (`===`) is unaffected.

A third fix, also `addToGates`: two DIFFERENT gates sharing the same rwx `agent` identity (a
realistic fleet shape) produced a `.failures`/`.errors` report that could not tell them apart,
and a failing call discarded every gate's individual outcome. Fixed by adding `index` (the
gate's position in the `gates` array) to every success result and every `.failures` entry, and
by attaching the FULL per-index `results` array — success and failure alike, same shape as the
resolved value on full success — to the thrown `AggregateError` as `.results`.

**On ship:** `gate.add`, `gate.rwxTools`, `gate.readAudit`, `addToGates`, the `rwx.added` phase,
the `rwx.add_rejected` phase, the `rwx.tightened` deny rule, and the 10,000-entry size cap all
join the 1.0 SemVer surface (§23.17). Built on `main`'s `feat/rwx-add` branch and shipped in
0.18.0.

### 23.22 `rwx.askUnheld`: ask instead of deny for a letter the agent does not hold (ruling #70)

**RULED (hamr, 2026-10-29; requested by the barebox sandbox). Shipped in 0.29.0.**
Today an action whose matched entry's letter is not in the agent's grant is a flat `rwx.denied`
(§23.4, §23.20). barebox needs an opt-in to ask a human instead, for chosen letters only. New
optional config key `rwx.askUnheld`: a list of distinct letters from `"r"`, `"w"`, `"x"`. Default
`[]` (unset, `null` and `[]` all mean the same), and the default is byte-identical to every prior
release.

1. **Decision.** In the tools branch and the bash branch of the rwx check, at the exact point that
   returns `rwx.denied`: if the matched entry's letter is in `askUnheld`, the gate returns
   `askHuman` with rule `rwx.ask` (the same rule name `askOn:"loose"` uses) instead, carrying
   `rwxLetters`, `rwxLetter` and, for a marker-carrying entry, `rwxMarker`. Otherwise it denies
   `rwx.denied` unchanged. The ask resolves through the normal `humanChannel` path: human allow
   gives allow (`humanChannel.allow`), human deny gives deny, and an ask with no `humanChannel`
   behaves as any other ask does today.
2. **Unchanged denies.** An unlisted agent, tool or command (`rwx.unlisted`), a joined bash
   command (`rwx.joined`), a bad tool identity (`tools.invalidTool`), a malformed row or config
   (`rwx.invalid`) and every other shape error still deny, whatever `askUnheld` holds. Only a
   correctly matched, well-formed entry whose letter is not granted can become an ask.
3. **Validation.** A non-array, a non-string element, an element not `r`/`w`/`x`, or a duplicate
   throws at construct time (`invalid bareguard config: rwx.askUnheld ...`). A value that is
   unusable when read at check time (the config object was mutated after construct) falls back to
   `[]`, which is the narrower behavior (deny), the same way `askOn` falls back to `"none"`.
4. **Interplay.** `askOn:"loose"` is unchanged and applies only to held letters. Budget letter
   counts (§23.10) are unchanged.
5. **Delegation.** bareguard derives a child's letters only (`clampRwxLetters`, §23.9); it derives
   no child copy of `askOn`, so none is invented for `askUnheld`. A child gate is configured by its
   caller.

**Supersedes** the parts of §23.8 / §23.20 that say an unheld letter always denies and that the
only ask is `askOn:"loose"` on a held letter, but only for letters the operator lists in
`askUnheld`. Nothing is inferred: an unlisted letter keeps the deny.

**SemVer surface (shipped in 0.29.0):** the config key `rwx.askUnheld` and its validation messages,
and its use of the existing `rwx.ask` rule and the `rwxLetters`/`rwxLetter`/`rwxMarker` ask and
audit fields.
