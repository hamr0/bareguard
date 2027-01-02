# bareguard — Integration Guide

> For AI assistants and developers wiring bareguard into a project.
> v0.18.0 | Node.js >= 22 | 1 production dep (`proper-lockfile`) | ships TypeScript types | Apache-2.0
>
> Full design spec: [`docs/product/bareguard-prd.md`](docs/product/bareguard-prd.md) — unified PRD.

## What this is

bareguard is the action-side runtime policy library every agent uses (or
should). One class (`Gate`), three call sites (`redact`, `check`, `record`),
thirteen primitives (bash, fs, net, budget, content, flags, secrets, audit,
limits, tools, defer-rate, spawn-rate, approval). Single audit log per
agent family. One `humanChannel` callback for all human escalations.

**rwx (PRD §23)** is not a fourteenth primitive — nothing in
`src/primitives/rwx.js` is exported publicly or tagged `@when`. rwx is
`Gate` **config wiring**: a second, mutually exclusive mode for the step-5
slot `tools.allowlist` occupies today. `primitives.json` (checked by
`npm run check:primitives`, which regenerates it and fails on drift) is the
authoritative entry list — read the file for the count. It holds the 13
domain primitives above, plus the rubric verbs, plus `addToGates()` and
`Gate`'s own harness-only methods (`Gate#add`, `Gate#rwxTools`,
`Gate#readAudit`, …) — tagged because the manifest is read by the AI
**building** a harness, not the running agent (which never holds a `Gate`
reference either way).
See [rwx mode](#rwx-mode-operator-tagged-capability-letters-23) below.

```
npm install bareguard
```

One entry point:
- `import { Gate, redact, defaultAuditPath, BudgetUnavailableError, SAFE_DEFAULT_DENY_PATTERNS, SAFE_DEFAULT_ASK_PATTERNS, globToRegex, matchAny } from "bareguard"`

## Which primitives do I need?

| I want to... | Use these |
|---|---|
| Gate every action my agent takes | `new Gate({...})` + `await gate.check(action)` before exec, `await gate.record(action, result)` after |
| Stop runaway spend or runaway turns | `budget.maxCostUsd`, `budget.maxTokens`, `limits.maxTurns` — all halt severity |
| Cap a non-money resource (writes, rows, bytes) | `budget.resources: { writes: 100 }` — halts on `budget.resource.<name>`; accrued from `result.counts: { writes: 1 }` (cumulative, decomposition-proof) |
| Warn before a hard cap (monitor, don't block) | `budget.softRatio: 0.8` — emits a non-blocking `budget_warn` audit line at 80% of any cap; never halts |
| Join a request to its outcome in the audit | every `check()` returns `decision.aid`; pass it to `record(action, result, { aid })` (or use `gate.run`, which threads it) — joins even byte-identical actions |
| Cap concurrent / nested children | `limits.maxChildren`, `limits.maxDepth` — action severity |
| Allowlist commands per-tool | `bash.allow: ["git", "ls"]` |
| Tag every tool/command with a capability letter, review a fleet at a glance | `rwx: { agent, agents, tools, bash }` — a second, mutually exclusive mode instead of `tools.allowlist`/`bash.allow`/`bash.classify` (§23, see [rwx mode](#rwx-mode-operator-tagged-capability-letters-23)) |
| Deny destructive command patterns | `bash.denyPatterns: [/sudo/, /rm\s+-rf/]` |
| Tier shell commands by severity → map to ceremony | `bash.classify: true` — classifies each command `safe`/`destructive`/`super_destructive` (Linux/macOS/Windows); tiers 2–3 raise the ask with `event.classification` + `event.tier`; the `humanChannel` maps severity → ceremony (PIN, 2-key, auto-deny). Best-effort/defeatable, **not** a sandbox. Tune via `extraDestructive` / `extraSuperDestructive` / `reclassify` |
| Restrict file paths the agent can read/write | `fs.readScope`, `fs.writeScope`, `fs.deny` |
| Egress allowlist / private-IP block | `net.allowDomains` (unset asks `net.allowDomains.unset`; `["*"]` opens), `net.denyPrivateIps` (default ON; only `false` turns it off) — gates any action carrying `url`/`args.url`, not just `type: "fetch"` (see note 15) |
| Share budget across parent + child processes | `budget.sharedFile: "/path/budget.json"` (uses `proper-lockfile`) |
| Reconstruct family tree from audit | one file at `$XDG_STATE_HOME/bareguard/<root-run-id>.jsonl`; grep `parent_run_id` |
| Keep secrets out of the audit log | **Default-on (BG-1):** keys `apiKey`/`api_key`/`authorization` + `Bearer …`/`sk-…` values are blanked on every audit line with no config. Extend with `secrets.keys: ["X-Api-Key", "*_token"]`; add value rules with `secrets.envVars: ["ANTHROPIC_API_KEY"]` / `secrets.patterns: [/sk-[A-Za-z0-9]{40,}/]`; opt out with `secrets.redactKeys: false` |
| Ask the human before destructive verbs | safe-default `content.askPatterns` ship; provide `humanChannel` callback |
| Deny/ask on a structured field (e.g. a memory adopter's verdict) | `flags: { provenance: { web: "ask" }, injectionRisk: { high: "deny" } }` — reads `action[field]` directly, before the allowlist |
| Confirm the human before *every* call of a tool (e.g. every `bash`) | `flags: { type: { bash: "ask" } }` — gates the always-present `type` field; fires even when the tool is allowlisted, routes through the one `humanChannel` (no separate approval channel) |
| Pre-filter MCP catalog by what the agent CAN call | `await gate.allows(action)` — pure boolean, no audit, no budget delta |
| One-shot wrapper: check + execute + record | `await gate.run(action, executor)` |
| Stop the run cleanly with a paper trail | `await gate.terminate(reason)` |
| Get deterministic stats at halt time | `await gate.haltContext()` — spend, turns, rate over audit log (incremental; reads only new bytes) |
| Run tests without temp files | `audit: { path: null }` — in-memory `gate.audit.entries` (v0.4) |
| Halt BEFORE overspend (not after) | `budget: { strict: true }` — pre-flight halt via trailing-avg projection (v0.4, opt-in) |
| Route halt prompts in multi-tenant | `event.action._ctx` is preserved verbatim on halt events (v0.4) |

**Most projects start with `Gate({ tools, budget, limits, humanChannel })`.** Add primitives as needed.

## Minimal wiring

```javascript
import { Gate } from "bareguard";

const gate = new Gate({
  tools: { allowlist: ["bash", "read", "fetch"] },
  bash:  { allow: ["git", "ls"], denyPatterns: [/sudo/, /rm\s+-rf/] },
  net:   { allowDomains: ["api.example.com"] },   // say it, or url actions ask (net.allowDomains.unset)
  budget: { maxCostUsd: 5.00, maxTokens: 100_000 },
  humanChannel: async (event) => {
    // Your UX: TUI, Slack, web button, PIN — bareguard knows none of it.
    return { decision: "allow" };
  },
});
await gate.init();

// In your agent loop:
const action = { type: "bash", cmd: "git status" };
const decision = await gate.check(action);  // audit auto-redacts if `secrets` is set
if (decision.outcome === "allow") {
  const result = await yourExecutor(action);                // your code
  await gate.record(action, result);                        // budget + audit
}
// decision.outcome is always "allow" or "deny" — never "askHuman".
// bareguard resolves askHuman internally via humanChannel.
```

## Wiring with humanChannel (the most important section)

bareguard collapses every human escalation into ONE callback. You register it;
bareguard calls it whenever a content `askPattern` matches OR a halt-severity
limit is hit. The runner only ever branches on terminal `allow` / `deny`.

```javascript
const gate = new Gate({
  // ...
  humanChannel: async (event) => {
    // event.kind:    "ask" | "halt"
    // event.action:  the action being checked (ALWAYS present in v0.4+; for
    //                halts, the cap was already exhausted on entry — this
    //                action didn't trip it, but it carries any caller-attached
    //                routing context like action._ctx.chatId).
    //                Use event.kind === "halt" as the discriminator, NOT
    //                event.action == null.
    // event.severity: "action" | "halt"
    // event.rule:    e.g., "content.askPatterns" | "budget.maxCostUsd"
    // event.reason:  human-readable
    // event.context: deterministic stats (spend, turns, rate, time-elapsed)

    if (event.kind === "halt") {
      // Run-level pause. Your UX should be loud and blocking.
      // Show event.context (spend, rate, last 5 ticks) so the human can decide.
      const choice = await loudPrompt(event);
      if (choice === "topup")    return { decision: "topup", newCap: 10.00 };
      if (choice === "terminate") return { decision: "terminate", reason: "operator stopped" };
      return { decision: "deny" };
    }

    // event.kind === "ask" — per-action confirmation
    const ok = await inlinePrompt(event);
    return { decision: ok ? "allow" : "deny" };
  },
});
```

**What bareguard does with each return value:**

- `{ decision: "allow" }` — emit `phase:"approval"` audit line, gate.check returns terminal `allow`.
- `{ decision: "deny", reason }` — emit `phase:"approval"`, gate.check returns terminal `deny` (severity preserved from original ask/halt).
- `{ decision: "topup", newCap, reason }` — only meaningful for halt. raises the cap atomically, emits `phase:"topup"`, **re-evaluates gate.check**. If still halts after re-eval, calls humanChannel again (capped at 5 iterations to prevent loops).
- `{ decision: "terminate", reason }` — emit `phase:"approval"` + `phase:"terminate"`, gate becomes sticky-terminated, every subsequent check returns deny.

**If `humanChannel` is not registered** and the eval reaches askHuman/halt: gate.check returns `{ outcome: "deny", severity: "halt", rule: "...originalRule...", reason: "...originalReason... (no humanChannel registered)" }`. Never silently allow.

**Optional `humanChannelTimeoutMs`** (default: unset = wait forever). If set, bareguard races your channel against a timer; if the timer wins, gate.check returns `{ outcome: "deny", severity: "halt", rule, reason: "humanChannel timeout after Xms" }` and emits a `phase:"approval"` audit line with the timeout reason. The timeout always denies — there is no "allow on timeout". If you want allow-on-timeout for an autonomous fleet, implement it inside your own `humanChannel` (return `{ decision: "allow" }` after your own setTimeout) so the policy is explicit in user code, not a bareguard default. The pending channel promise is not cancelled; if it later resolves, the result is dropped (the agent will re-prompt on the next gate.check).

## Wiring shared budget across processes

Parent and children share one budget file via `proper-lockfile`.

```javascript
// Parent (say what is open too: tools.allowlist / bash.allow / net.allowDomains, see Closed defaults)
const gate = new Gate({
  budget: { maxCostUsd: 5.00, sharedFile: "/run/agent/budget.json" },
  limits: { maxChildren: 4, maxDepth: 3 },
  humanChannel: parentHumanChannel,
});

// When parent spawns a child, set env vars:
const child = spawn("node", ["worker.js"], {
  env: {
    ...process.env,
    BAREGUARD_BUDGET_FILE: "/run/agent/budget.json",
    BAREGUARD_AUDIT_PATH:  gate.audit.filePath,        // ONE audit file for the whole family
    BAREGUARD_PARENT_RUN_ID: gate.runId,
    BAREGUARD_SPAWN_DEPTH:   String(gate.spawnDepth + 1),
  },
});

// Child code (worker.js):
const childGate = new Gate({
  budget: { /* cap inherited from shared file */ },
  // path / parent_run_id / spawn_depth all picked up from env vars automatically
});
await childGate.init();
```

The child writes to the same audit file via `O_APPEND` atomicity (POSIX
guarantees < 4KB; Windows uses a lock fallback automatically, with a concurrency limit: gotcha 11). Reconstruct the
family tree with one grep:

```bash
grep '"parent_run_id":"<parent-run-id>"' run.jsonl
```

## Wiring secrets redaction

**Redaction is DEFAULT-ON (BG-1).** Even with no `secrets` block, the gate blanks
a narrow set on every audit line: case-insensitive keys `apiKey` / `api_key` /
`authorization` (by *name*, regardless of value) plus value patterns `Bearer …`
and `sk-…`. This is the backstop for the unknowing adopter who threads a live
provider into `_ctx` — `action._ctx.provider.apiKey` never lands raw on disk.
Redaction is **audit-only and non-mutating**: eval/execute see the real action
(policy matching is never weakened) and the caller's object is untouched.

The default is **deliberately narrow** — it excludes `*_token` / `*_secret`
globs because those false-positive on `page_token` / `csrf_token` and would
corrupt the audit. Extend or opt out via config:

```javascript
const gate = new Gate({
  secrets: {
    keys:     ["X-Api-Key", "*_token"],          // extend default-on key set (suffix glob ok)
    envVars:  ["ANTHROPIC_API_KEY", "GITHUB_TOKEN"], // also blank these env *values*
    patterns: [/ghp_[A-Za-z0-9]{36}/],           // and these value patterns
    // redactKeys: false,                        // disable the default-on backstop entirely
    //                                           // (explicit envVars/patterns/keys still apply)
  },
  // ...
});

// No pre-redaction. Eval runs on the real action; only the persisted log is masked.
await gate.check(rawAction);
await gate.record(rawAction, rawResult);

// `redact()` is exported for ad-hoc redaction outside the gate (also default-on).
import { redact } from "bareguard";
const masked = redact(anyObject, { patterns: [/sk-[A-Za-z0-9]{40,}/] });
```

Format: `[REDACTED:key=apiKey]` for key-name matches, `[REDACTED:ANTHROPIC_API_KEY]`
for env-var matches, `[REDACTED:pattern=sk-...]` for pattern matches. **Never**
shows full secrets or the suffix. Env-var redaction needs values ≥ 8 chars (a
short env var like a port isn't redacted). Caller is still responsible for the
shape of **results** before `gate.record` — but the same redactor runs over them.

`redact()`'s key-aware walk also guards its own structural hazards on a caller
object: a cycle (an object referencing itself, directly or through a shared
reference) redacts to `[REDACTED:circular]` at the point of the repeat, and
recursion past `MAX_WALK_DEPTH` (100 levels) redacts to `[REDACTED:depth]` —
both leave the rest of the object's key-based redaction intact rather than
bailing out of the whole walk. An own `toJSON` function on any object in the
tree is dropped from the redacted copy (it would otherwise let `JSON.stringify`
bypass the walk's redaction via its return value). `redact()` never throws,
by contract, on a self-reference, a `BigInt`, a throwing `toJSON`, a throwing
getter, or sheer nesting depth (50,000 levels, no cycle).

## Eval order in detail

```
PRE-EVAL (cross-cutting, all halt severity)
  P-1. safeAction(action)           ← own-props-only null-proto copy (no inherited field can flip a decision); run() also executes this copy
  P0. secrets.redact(action)        ← mutation, not a decision step
  P1. budget.check()                ← halt if exceeded
  P2. limits.maxTurns               ← halt if exceeded
  P3. gate.terminated check         ← halt if previously terminated

THE 6 STEPS (first match wins; all action severity unless noted)
  1. tools.denylist                 → deny
  2. content.denyPatterns           → deny  (universal, e.g., DROP TABLE)
       content.unserializable       → deny  (an action that cannot be serialized
                                      for pattern matching — e.g. a cycle, a BigInt,
                                      a throwing toJSON/getter — fails CLOSED here,
                                      before the deny patterns ever run; reachable
                                      from step 4's ask check too, on its own, if
                                      content.denyPatterns is configured empty)
  2b. flags deny                    → deny  (action[field] value maps to "deny", e.g. injectionRisk:"high")
  3. per-action-type deny rules     → deny
        bash.denyPatterns / bash.allow (when action.type === "bash")
        fs.deny / fs.readScope / fs.writeScope (when read/write/edit; order:
          fs.deny → .unset → lexical miss → .symlinkRoot → .danglingSymlink/.resolveError → .symlinkEscape → fs.deny.resolved)
        net.allowDomains / net.denyPrivateIps (when the action carries url/args.url)
        UNSET bash.allow / net.allowDomains do not return here: the ask is held, a later deny wins,
          and it is raised with step 5's unset ask (ONE ask) BEFORE step 4 — see "Closed defaults" below
        limits.maxChildren / limits.maxDepth (when spawn)
        tools.denyArgPatterns (any tool with matching args)
  4. content.askPatterns            → askHuman  (fires even on allowlisted tools)
  4b. flags ask                     → askHuman  (action[field] value maps to "ask", e.g. provenance:"web")
  5. tools.allowlist enforcement    → set+match: allow; set+miss: deny (rule: tools.allowlist.exclusive)
                                      UNSET asks (tools.allowlist.unset); see "Closed defaults" below
     (set to [] = scope of nothing = deny all; a non-array denies via tools.allowlist.invalid;
      an ABSENT/null key asks tools.allowlist.unset, except in rwx mode)
     — OR, if `rwx` config is present, rwx mode runs in this SAME slot instead
       (mutually exclusive with tools.allowlist/bash.allow/bash.classify, §23.2):
       an unlisted tool/command/agent denies rwx.unlisted, a listed-but-insufficient
       letter denies rwx.denied, an unmatchable rwx config denies rwx.invalid, and a
       joined/chained bash command not listed verbatim denies rwx.joined. See
       [rwx mode](#rwx-mode-operator-tagged-capability-letters-23) below.
  6. default                        → allow (only reached when nothing above decided)

AFTER THE 6 STEPS (only when a `rubric` is configured; deny-only, Law 9)
  R. rubric advance rules           → deny  (rubric.invalid on every action; for an action whose
                                      `type` or valid `tool` is in `rubric.advanceOn`: rubric.unminted → rubric.exhausted →
                                      rubric.stopped → rubric.red → rubric.output-mismatch → rubric.needs-accept,
                                      which is an ask on an `accept: "live"` checkpoint). Runs after the floor,
                                      so it can add a deny and never turn a floor deny/ask into an allow.
```

**rwx runs where `tools.allowlist` runs — nothing earlier changes.** `flags` at
2b/4b, `content.denyPatterns` at step 2, and every other universal deny/ask
still fire first: e.g. an rwx-held `bash` command matching a *universal*
`content.denyPatterns` default (like `rm -rf /`) denies at step 2 with rule
`content.denyPatterns`, never reaching rwx's own `rwx.joined` check at step 5.

Universal denies first (1-2b-3), universal asks second (4-4b), capability scope third (5), default last (6). Allowlist is **scope-only** — does not silence asks (this is a v0.5 amendment to v0.4's original spec). **`flags` reads a named field's value directly** (`action.provenance` / `action.injectionRisk`), never `JSON.stringify` — so an adopter passes a structured verdict, not text. Both arms sit before the allowlist, so a flagged action is gated even when its `type` is allowlisted (floor supremacy). Rule id is `flags.<field>` (e.g. `flags.injectionRisk`).

### Closed defaults: unset asks, `["*"]` opens (ruling #86)

Say what is open, or the action asks. Unset `tools.allowlist` (outside rwx), `bash.allow` and `net.allowDomains` raise an ask with rule `tools.allowlist.unset`, `bash.allow.unset`, `net.allowDomains.unset`; with no `humanChannel` an ask is a deny, and a human `{decision:"allow"}` lets that one action through. A sole `["*"]` opens an area on purpose (`bash.allow: ["*"]` also skips the shell-metacharacter check; `"*"` mixed with other entries throws at construct and denies `<key>.invalid`). `net.denyPrivateIps` is ON by default and only `false` turns it off; it is a hostname string check with no DNS (covers `localhost`, `*.localhost`, a trailing dot, and private/loopback/link-local IP literals), so a public name that resolves to `10.x` still passes; use a DNS-aware wall like barebox for that. `fs` is unchanged (unset = deny `fs.*.unset`). In rwx mode the tools rule is skipped (rwx denies by absence) but the net rule applies, so rwx users set `net` too.

```javascript
// budget-only gate, everything open on purpose
new Gate({ budget: { maxCostUsd: 5 },
  tools: { allowlist: ["*"] }, bash: { allow: ["*"] },
  net: { allowDomains: ["*"], denyPrivateIps: false } });
```

**`gate.allows()` and the three unset asks.** `allows()` treats an ask as allowed (released behaviour) EXCEPT these three: it returns `false`, so `filterTools` hides the tool and a directory-grep `canRead` prunes the file instead of reading it with nobody asked. The quiet failure mode of an un-migrated harness is an empty tool menu or an empty grep; `await gate.explain(action)` names the rule without auditing or asking (pure like `allows()`, so safe per file): `{ allowed, outcome, rule, severity?, unset?, also? }`, where `allowed` always equals `allows()`, `unset` (only for these asks) is always an array of the rule names, `rule` is `null` on a plain allow, and there is no `reason` (it can echo action content). `check()` of the same action also names the rule, but audits and asks. A deny anywhere wins over a held unset ask. An action gets ONE ask: it names every unset area (`event.unset`) and folds in a coinciding `bash.classify` tier, `content`/`flags` ask or rwx ask (`event.also`, plus the `classification`/`tier` fields), so one `allow` cannot skip a question. A humanChannel that answers `terminate` ends the run on the first unset action.

## Halt vs deny

| Scenario | Severity | What the runner does |
|---|---|---|
| `tools.denylist` match | action | return error to LLM, continue loop |
| `content.denyPatterns` match (e.g., `DROP TABLE`) | action | return error to LLM, continue loop |
| `content.unserializable` (action cannot be pattern-matched at all) | action | return error to LLM, continue loop |
| `flags.<field>` deny (e.g., `injectionRisk: "high"`) | action | return error to LLM, continue loop |
| `flags.<field>` ask (e.g., `provenance: "web"`, after humanChannel resolves) | action | terminal allow or deny |
| `bash.denyPatterns` (e.g., `sudo`) | action | return error to LLM, continue loop |
| `fs.deny`, `fs.readScope`, `fs.writeScope` | action | return error to LLM, continue loop |
| `net.allowDomains`, `net.denyPrivateIps` | action | return error to LLM, continue loop |
| `tools.allowlist.unset`, `bash.allow.unset`, `net.allowDomains.unset` (area not said; with no `humanChannel` a deny) | action | after humanChannel resolves: terminal allow or deny; the ask names every unset area (`event.unset` / `event.also`) |
| `tools.allowlist.exclusive` (not in scope) | action | return error to LLM, continue loop |
| `tools.denyArgPatterns` | action | return error to LLM, continue loop |
| `rwx.unlisted` (tool/command/agent not in the rwx maps) | action | return error to LLM, continue loop |
| `rwx.denied` (listed, but the agent's letters don't cover it) | action | return error to LLM, continue loop |
| `rwx.joined` (chained/redirected bash not listed verbatim) | action | return error to LLM, continue loop |
| `rwx.invalid` (malformed rwx config/letters read at runtime) | action | operator config bug — a rule the gate cannot evaluate fails closed |
| `fs.invalidPath` (path missing, or present but not a string) — `net.invalidUrl`, `bash.invalidCmd` (url/cmd present but not a string; missing is a different, primitive-specific behavior — see each primitive) | action | return error to LLM, continue loop |
| `tools.allowlist.invalid` (allowlist present but not an array) | action | operator config bug — fix the config; the gate denies until then |
| `tools.denyArgPatterns.invalid` (a per-tool pattern list present but not an array) | action | operator config bug — a deny rule the gate cannot evaluate fails closed |
| `limits.maxChildren`, `limits.maxDepth` | action | return error to LLM, continue loop |
| `content.askPatterns` (after humanChannel resolves) | action | terminal allow or deny |
| **`budget.maxCostUsd`, `budget.maxTokens`** | **halt** | **escalate to humanChannel; never bubble to LLM** |
| **`limits.maxTurns`** | **halt** | **escalate to humanChannel; never bubble to LLM** |
| **`gate.terminated`** (after previous terminate) | **halt** | **all subsequent checks deny+halt; agent loop exits cleanly** |

**Action severity:** the LLM sees a structured error and can adapt (try a different tool, ask the user, give up gracefully).

**Halt severity:** the run is over unless a human approves a topup. The LLM **must not** see this — it would loop trying to retry. bareguard handles this by calling humanChannel internally and only returning terminal allow/deny to the runner.

## rwx mode: operator-tagged capability letters (§23)

A second, **mutually exclusive** mode of control beside the closed
`tools.allowlist`/`bash.allow`/`bash.denyPatterns`. Instead of one shared
allowlist, the operator tags every tool and every bash command with a single
letter — `r` (read, changes nothing), `w` (write, a later write can set it
back), `x` (execute, cannot be undone — unsure, tag `x`) — and gives every
agent a three-letter ceiling (`"rw-"`, `"r-x"`, …). The payoff is review at
scale: one small file reads `researcher r--`, `fixer rw-`, `deployer rwx`,
instead of per-agent allowlists.

### Config shape — a parsed object, never a file path

```js
rwx: {
  agent:   "fixer",                                    // this gate's agent name
  agents:  { researcher: "r--", fixer: "rw-", deployer: "rwx" },
  tools:   { read: "r", "fetch.get": "r", "fetch.post": "w", write: "w",
             edit: { letter: "w", marker: "loose" }, deploy: "x" },
  bash:    { "git status": "r", "git commit": "w", "git push": "x" },
  letters: "rw-",   // optional: explicit override — how a spawned child receives
                     // its parent-clamped grant; skips the `agents` lookup. Falls
                     // back to the BAREGUARD_RWX_LETTERS env var.
  askOn:   "none",  // optional (default): "none" | "loose" — see below.
  askUnheld: [],    // optional (default []): letters whose UNHELD match asks, not denies — see below.
}
```

bareguard **never reads `bareguard.rwx.json` itself** — it takes the parsed
object; your caller does the file I/O (§23.13 decision 4). Verified: passing
a file *path* string as `rwx` throws at construct time (`rwx must be a plain
object`), not a silent no-op.

### Two modes, exclusive — both construct-time throws

Configuring `rwx` **together with** `tools.allowlist` / `bash.allow` /
`bash.denyPatterns` throws at construct time (`rwx is mutually exclusive
with …`, verified above) — nobody is left guessing which mode is in charge.
Setting `bash.classify: true` in rwx mode **also throws** (`bash.classify is
not usable together with rwx`) — `bash.classify` is a *danger* list that
fails open (unmatched = "safe"), backwards for a mode built on deny-by-absence;
it stays available, unchanged, for allowlist-mode users. With no `rwx` config
at all, behavior is byte-identical to today — no code path changes.

### Where it runs in the eval order

rwx runs in the **exact same step-5 slot** `tools.allowlist` occupies — see
[Eval order in detail](#eval-order-in-detail). Everything before it still
fires unchanged: `content.denyPatterns`/`content.unserializable` (step 2),
`flags` deny (2b), per-action-type deny rules (step 3, e.g.
`fs.readScope`/`net.allowDomains`), `content.askPatterns` (step 4), and
`flags` ask (4b) — all run **before** rwx, even for a tool/command the agent
holds the letter for. Verified: `flags: { injectionRisk: { high: "deny" } }`
denies a `write` action with `rule: "flags.injectionRisk"` even though the
agent holds `w` for `write` in its rwx grant — rwx never gets evaluated.
Likewise, a bash command matching a *universal* `content.denyPatterns`
default (e.g. `rm -rf /`) denies at step 2 with `rule: "content.denyPatterns"`
before rwx's own joined-command check ever runs.

### Content safe-defaults still run before rwx

With `rwx` set and no `content` key, the `content` safe-defaults still run (step 2 and step 4, before rwx) over the serialized action, `url` and `method` included. rwx implies nothing about them: even `letters: "rwx"` gets `content.askPatterns` asks on a `PUT`/`PATCH`/`DELETE` `method` (the shipped pattern reads `"method":"DELETE"` etc. in the serialized action) and `content.denyPatterns` denies (`DROP TABLE`, `rm -rf /` anywhere in the action, a `url` too). Verified with `rwx: { tools: { fetch: "x" }, letters: "rwx" }`: `{type:"fetch", url, method:"PUT"}` / `"PATCH"` / `"DELETE"` → `content.askPatterns` (a denying `humanChannel` gives a deny; no `humanChannel` denies), `GET` → `rwx.allow`, `args:{cmd:"DROP TABLE users"}` and `url: "...?q=rm -rf /"` → `content.denyPatterns`. To opt out, set `content: { askPatterns: [], denyPatterns: [] }`: all of those then reach `rwx.allow`.

### Deny by absence, loudly — the rule ids

An unlisted tool, unlisted command, or unlisted agent is **denied, never
asked, never guessed**:

| Rule | Fires when |
|---|---|
| `rwx.allow` | the action's letter is covered by the agent's grant — terminal allow |
| `rwx.unlisted` | the tool/command/agent is not present in the rwx maps at all |
| `rwx.denied` | the tool/command IS listed, but the agent's letters don't cover its tagged letter |
| `rwx.joined` | a bash command contains a joined/chained/redirect construct and isn't listed **verbatim** |
| `rwx.invalid` | the `rwx` config (or a value mutated after construction) is shape-broken and cannot be evaluated — fails closed, same family as every other `<key>.invalid` rule |
| `rwx.ask` | (D103, only under `askOn:"loose"`) the letter IS covered, but the matched entry's marker is `"loose"` — asks via `humanChannel` instead of allowing. Also (ruling #70) under `rwx.askUnheld`: the entry's letter is NOT covered but is listed there — asks instead of `rwx.denied` (see "Asking for an unheld letter") |

An agent name absent from `rwx.agents` resolves to letters `"---"` — it
starts, but every action denies with `rwx.unlisted`. Verified:
`rwx: { agent: "ghost", agents: { fixer: "rw-" } }` → `check({type:"read"})`
→ `{"outcome":"deny","rule":"rwx.unlisted","reason":"agent \"ghost\" is not
in the rwx agents map — it holds \"---\""}`.

### Bash — two rules only (§23.6)

1. **Leading-word match, longest listed prefix wins**, word-boundary aware
   (`"ls"` never matches `"lsblk"`) — the boundary is ASCII space **only**
   (`cmd === key || cmd.startsWith(key + " ")`), NOT shared with `bash.allow`'s
   `startsWithWordBoundary` helper, and not any Unicode whitespace. **Known
   limit:** a tab-separated command like `"git\tstatus"` denies as unlisted
   even though a shell runs it identically to `"git status"` — a 0.19.1
   change to share `bash.allow`'s space-or-tab boundary was reverted before
   shipping, because that helper's "prefix already ends in whitespace"
   shortcut let a trailing-whitespace rwx key (e.g. `{"rm ": "x"}`) match far
   more commands than intended, not just ones split by a tab. Fail-safe
   direction (over-deny, never a bypass), so left as the documented
   space-only behavior rather than reintroduced. `git status --short` matches
   the key `"git status"`. A blank/whitespace-only key (`""`, `"  "`) throws
   at `Gate` construction (0.19.1) — `matchBash` treats `""` as a prefix every
   command starts with, so it would otherwise match any command with a
   leading space; `matchBash` also skips one at runtime as a TOCTOU backstop.
   Scoped to `rwx.bash`: `rwx.tools`/`rwx.agents` match by exact identity,
   not prefix, so a blank key there isn't the same hole.
2. **Joined/chained commands are denied unless listed verbatim in full.**
   "Joined" means `;` `&` `|` `` ` `` `$` `(` `)` newline/`\` continuation,
   **and redirects** `>` `>>` `<` (closed during the POC per §23.14). A quote-
   aware scan (§23.13 decision 1) avoids false denies on quoted metacharacters:
   single-quoted spans are fully literal (`grep 'a;b|c' file.txt` is NOT
   joined — verified, allows on the `grep` prefix); inside double quotes,
   `$`/backtick still count as live expansion but other metacharacters don't
   (`git commit -m "fix (typo)"` is NOT joined — verified, allows). An
   **unterminated** quote (single or double) fails closed as joined —
   verified. `$VAR` used **outside** any quotes (e.g. `echo $HOME`) is a live
   metacharacter and denies as joined too — verified; this is a stated known
   limit, not a bug (§23.16).

Readers that can run other programs (`less`, `vim`, `find -exec`, `awk`,
`xargs`, `env`) are deliberately left out of bareguard's shipped starter
file — add them only if you've thought about it.

### `git status` — tagged `r`, a documented exception, not an oversight

The bare `git status` command rewrites `.git/index`: git-status(1)'s OUTPUT
section states "Writing out the updated index is an optimization that isn't
strictly necessary" — the same class of bare-command write that makes `git
fetch` above `w`, not `r`. The shipped starter keeps `git status` tagged `r`
anyway, on hamr's explicit call: it is the single most common read an agent
performs, and the write is an internal index cache in the *same* repo —
reversible, invisible to the work product, and re-derivable from the tree at
any time. An operator who wants strictness retags it `w` themselves; this is
a deliberate, recorded exception (see `bareguard.rwx.json`'s own `_notes`),
not a gap the way `git diff --output=` was.

### `fetch.get` / `fetch.post` — split by action type, not a second axis (§23.13 decision 3)

rwx has no "verb" axis inside a tool — one action `type` = one letter
(§23.7). A `fetch` tool that both reads (GET) and writes (POST) can't be
tagged once, so the convention is to **emit a different `action.type`** for
each verb (`"fetch.get"`, `"fetch.post"`) and tag each separately in
`rwx.tools`, exactly like `github.create_pr`. bareguard does not special-case
these strings — it matches `action.type` **literally** against the map, so
the split only works if your caller sets `action.type` accordingly. Verified:
with `tools: { "fetch.get": "r", "fetch.post": "w" }`, checking
`{type:"fetch.get"}` and `{type:"fetch.post"}` each allow with the tagged
letter, but a bare `{type:"fetch"}` denies `rwx.unlisted` — the plain type is
not implicitly covered by either split entry.

### Marker-carrying entries + `rwx.askOn` (D103, settled with rwxmap, 2026-09-24)

A `tools`/`bash` map entry is EITHER a bare letter string — `"w"`, unchanged,
forever legal, the **human-written** form — OR an object
`{ letter: "w", marker: "loose" }`, the shape an offline labeller like
rwxmap can emit. `marker` is exactly `"tight"|"loose"|"settled"` — **not**
`"strict"`. Any other key on the object (e.g. rwxmap's `evidence`) is
ignored — it never enters `bareguard.rwx.json`. A malformed entry (missing/
non-string `letter`, a `letter` not one of r/w/x, or a value that is
neither a string nor a plain object) denies `rwx.invalid` at read time and
throws at construct time — same family as every other rwx shape guard.

**The marker only ever tightens.** It never grants a letter a bare
`rwx.denied` would still deny, never skips a deny, and never turns a deny
into an ask or an allow. `tight` and `settled` never ask, no matter what
`askOn` is set to. A missing or unrecognized marker string on an object
entry normalizes to `"loose"` (typo-safety: it asks rather than silently
sailing through as if it were `tight`/`settled`).

`rwx.askOn` is a new opt-in knob: `"none"` (default) or `"loose"`. With
`askOn: "none"` — the default — behavior is byte-identical to every prior
release, whether or not any entry carries a marker. With
`askOn: "loose"`, an action whose matched entry's normalized marker is
`"loose"` asks via `humanChannel` **instead of** allowing — at the exact
same step-5 slot rwx already occupies, so everything ahead of it (steps 1–4,
4b) still fires first, unchanged. The letter is still required first: an
agent lacking the letter denies `rwx.denied` and never reaches the ask.

Verified — `rwx: { agent: "fixer", agents: { fixer: "rw-" }, tools: { edit:
{ letter: "w", marker: "loose" } }, askOn: "loose" }`, agent holds `rw-`
(has `w`), `humanChannel` answers `{decision:"allow"}`:

```
humanChannel event: {"kind":"ask","rule":"rwx.ask",
  "reason":"\"edit\" is tagged \"w\" with marker \"loose\" — rwx.askOn:\"loose\" asks before allowing (letter is held)",
  "rwxLetters":"rw-","rwxLetter":"w","rwxMarker":"loose", ...}
audit gate line (askHuman): {"phase":"gate","decision":"askHuman","rule":"rwx.ask",
  "rwxLetters":"rw-","rwxLetter":"w","rwxMarker":"loose", ...}
audit gate line (final):    {"phase":"gate","decision":"allow","rule":"humanChannel.allow", ...}
check() resolves to:        {"outcome":"allow","rule":"humanChannel.allow", ...}
```

`gate.clampRwxLetters` (delegation, §23.9) and `budget.resources` accrual
(§23.10) both already resolve object-form entries to their letter
transparently — neither reads or cares about `marker`.

**This starter file (`bareguard.rwx.json`) stays bare-letter only.** A
marker is the shape an *offline labeller* derives from its own evidence; the
starter is the human-written form, and adding markers to a shipped example
would blur that line. If you generate a draft `tools` section from a spec
(e.g. via rwxmap), review it — including every `settled` row, which is a
mechanically-derived residual, not a confirmed state (PRD §23.20) — before
committing it as your own `bareguard.rwx.json`.

rwxmap (`github.com/hamr0/rwxmap`, WIP) labels every OpenAPI operation r/w/x mechanically and marks rows it is unsure of (`tight`/`loose`) for human review; its exporter (`exportGate`) writes those labels straight into a bareguard `rwx` config. Its labels are suggestions, not verdicts: it never refuses, it only labels, and the gate enforces every row (unlike an MCP hint that nothing enforces). A site met mid-run goes through `gate.add()`/`addToGates()` instead. bareguard never imports rwxmap.

### Asking for an unheld letter — `rwx.askUnheld` (ruling #70)

`rwx.askUnheld` is an opt-in list of letters from `"r"`, `"w"`, `"x"`
(default `[]`; unset, `null` and `[]` are byte-identical to every earlier
release). When a matched tool or bash entry carries a listed letter that the
agent does **not** hold, the gate asks via `humanChannel` (rule `rwx.ask`,
event and audit fields `rwxLetters` / `rwxLetter`, plus `rwxMarker` when the
entry has one) instead of denying `rwx.denied`. A human `allow` allows
(`humanChannel.allow`); a human `deny` denies. With no `humanChannel`
registered the ask denies like any other ask (reason ends
`(no humanChannel registered)`). A letter not in the list still denies
`rwx.denied`.

Only a correctly matched, well-formed entry can become an ask. An unlisted
agent, tool or command (`rwx.unlisted`), a joined bash command
(`rwx.joined`), a bad tool identity (`tools.invalidTool`) and a malformed
row or config (`rwx.invalid`) deny exactly as before, even with
`askUnheld: ["r","w","x"]`. `askOn:"loose"` is unchanged and still applies
only to letters the agent holds. Budget letter counts are unchanged.

A non-array, a non-string element, an element that is not `r`/`w`/`x`, or a
duplicate throws at construct time (`invalid bareguard config:
rwx.askUnheld ...`). If the value is mutated into something unusable after
construct, it reads as `[]` at check time (deny).

bareguard derives a child's letters only (`gate.clampRwxLetters`); it
derives no child copy of `askOn` or `askUnheld`, so a child gate sets its own.

### `gate.allows()` filtering (the hide half of enforcement, §23.5)

Enforcement is two places: (1) **hide** — your harness calls
`await gate.allows(action)` per candidate tool before handing the model its
catalog, so a tool the agent's letters don't cover is never offered; (2)
**deny backstop** — `gate.check()` still denies it even if a model calls a
hidden tool by name, so prompt injection can't widen the grant (the model
never sees or handles the letters). Verified: with
`tools: { read: "r", deploy: "x" }` and agent letters `"rw-"`,
`gate.allows("read")` → `true`, `gate.allows("deploy")` → `false`.

### Delegation — attenuate only (§23.9)

`gate.clampRwxLetters(requestedLetters = "rwx")` computes a child's letters
as `min(what the parent requested for it, what the parent itself holds)` per
letter — a child can never outgrow its parent. Pass the result as the
child's `rwx.letters` (or `BAREGUARD_RWX_LETTERS`), on the same channel
`spawnDepth`/`BAREGUARD_SPAWN_DEPTH` already travels on; the clamp runs in
the **parent's** gate at spawn time — a child never verifies its own
letters. `spawn` itself carries **no letter** (rejected: `spawn = x`, §23.15
— every agent with helpers would read as dangerous and the fleet scan would
stop working); fan-out stays bounded by `limits.maxDepth`/`maxChildren`/
`spawn.ratePerMinute`. Verified: agent `manager` holding `"r-x"` →
`clampRwxLetters("rwx")` → `"r-x"` (attenuated to the parent's own grant);
`clampRwxLetters("rw-")` → `"r--"` (attenuated further, to the intersection).

**bareguard does not tag `spawn` for you.** §23.9 rejects an *automatic*
`spawn = x` tag, but that does not exempt `spawn` from deny-by-absence
(§23.4) — like any other tool, an unlisted `spawn` action type denies
`rwx.unlisted`. If your agents spawn children, add `spawn` to `rwx.tools`
explicitly with the letter you intend (commonly `w`, since a spawn can be
undone by the child simply not being used further, or `x` if your operator
treats fan-out as irreversible) — the shipped starter file tags it, see
below.

### Audit fields

The audit line carries the letter: an rwx decision (allow, deny, or the
D103 `askHuman`) attaches `rwxLetters` (the agent's full 3-letter grant)
and, once a specific tool/command has been matched against the maps,
`rwxLetter` (the single letter that matched) and, for an object-form entry,
`rwxMarker` (its normalized `"tight"|"loose"|"settled"` marker). All three
ride the plain, non-redacted audit fields (same treatment as
`rule`/`severity`) — verified on a live audit line:
`{"...","rule":"rwx.allow","rwxLetters":"rw-","rwxLetter":"r"}` for a
bare-string entry (no `rwxMarker` — bare strings carry none), and
`{"...","rule":"rwx.ask","rwxLetters":"rw-","rwxLetter":"w","rwxMarker":"loose"}`
for an object-form entry under `askOn:"loose"` (both captured live, see the
[marker-carrying entries](#marker-carrying-entries--rwxaskon-d103-settled-with-rwxmap-2026-09-24)
section above). Absent entirely on a non-rwx gate's audit line —
byte-identical to today.

### Runtime growth for spec-less sites — `gate.add()`, `gate.rwxTools()`, `addToGates()` (§23.21)

For a site the operator never listed and never reviewed, `gate.add(entries)`
grows a running gate's `rwx.tools` map in memory, mid-run: `await
gate.add({ key: "r"|"w"|"x" | { letter, marker } })`, the same shapes
`rwx.tools` accepts at construct time. **Tighten-only, both axes, against any
key already present** (a hand-written one included): the letter can only
rise (`r < w < x`); an entry marked `"loose"` can only move to another
`"loose"` entry, never to `"tight"`/`"settled"`/a bare letter. Only the tools
map is reachable — `bash`, `agents`, and the grant never move. All-or-nothing
per batch, capped at 10,000 keys, audited both ways (`rwx.added` /
`rwx.add_rejected`). The committed `bareguard.rwx.json` file is never
written to — `add()` mutates only the gate's own private, construct-time
deep-copied map. Full contract: `src/gate.js`'s own `add()`/`_addOnce` JSDoc,
PRD §23.21.

**`gate.rwxTools()`** is `add()`'s read counterpart — added in 0.18.0 to
close a gap the rwx-e2e bench flagged (a harness had no public way to read
"what does the gate currently believe this key's letter is," only the
private `gate.cfg.rwx.tools`). Returns a DECOUPLED deep copy of the current
tools map — mutating the returned object at any depth can never affect the
gate's live decisions or a future `check()`/`add()` — or `null` when the
gate has no `rwx` config at all (the documented sentinel for "not in rwx
mode"). Exposes only the tools map; `bash`/`agents`/the grant are not
reachable through it.

```js
const snapshot = gate.rwxTools(); // { search: "r", export: { letter: "w", marker: "loose" } }
snapshot.export.letter = "x"; // harmless — this is a copy, not the live map
```

**`gate.readAudit()`** is the documented, READ-ONLY way to read a gate's own
audit log back programmatically — for a replay/reconciliation reader
confirming "every allow line traces to the tools map at that log position"
(the exact contract the rwx-e2e bench's replay exercises). It returns a
DECOUPLED copy of every line, in both file and fileless mode — mutating the
returned array or any line in it, at any depth, can never affect the gate's
live audit state.

This replaces an earlier documentation call that blessed
`gate.audit.readAll()` itself as the replay path. That turned out to be a
real gap, not just a naming one: `gate.audit` is the LIVE `Audit` instance,
and `Audit` carries a public `emit()` — any caller holding a `Gate`
reference could already write an arbitrary line straight onto the log (e.g.
a forged `rwx.added` entry never validated by `add()`), and `readAll()`
would hand it back indistinguishably from a real one. `readAudit()` does not
close that write path — `gate.audit` is unchanged, still public, still
carries `emit()`, and code that already holds a `Gate` reference is trusted
the same way `add()` itself trusts its caller (the audit log records what
the GATE did; it was never meant to be tamper-evident against code that
already has gate access). What `readAudit()` adds is simply a documented
read path that hands out no write capability of its own — a caller that
only ever calls `readAudit()` can read the log back but can never forge a
line through it.

`readAudit()` is a plain instance method on `Gate`. As of 0.18.1 it, `add()`,
and `rwxTools()` each get their own `primitives.json` entry (`Gate#readAudit`
/ `Gate#add` / `Gate#rwxTools`) — `check()`/`record()` remain documented as
part of the one `Gate` primitive, since they're the universal Axis-A path
every caller uses, not a harness-only rwx/audit verb.
`gate.audit.readAll()` and `gate.audit.entries` (fileless mode) still exist
and still work exactly as before — this is additive, not a removal — but
they are no longer the DOCUMENTED path; prefer `gate.readAudit()`.

**`addToGates(gates, entries)`** is a top-level export (`import { addToGates
} from "bareguard"`) that fans one learned entry batch out to a whole fleet
of gates in a single call — closing a second rwx-e2e finding: one `Gate` per
agent identity meant a harness had to fan `gate.add()` out to every gate by
hand, with no built-in "add to every gate for this operator's fleet" call.
**Not all-or-nothing across gates** — each gate is fully independent (its
own lock, tighten-only check, cap, audit line via its own `add()`), and
every gate is attempted even if an earlier one throws. On full success it
resolves to `[{ index, gate: <identity>, ok: true }, ...]` (`<identity>` is
the gate's `rwx.agent`, or its `runId` if rwx isn't configured; `index` is
the gate's position in the `gates` array). If one or more gates rejected, it
throws a single `AggregateError` whose `.errors` holds each failing gate's
own thrown `Error`, whose `.message`/`.failures` (`{index, gate,
message}[]`) name which gate(s) failed and why, and whose `.results`
carries the FULL per-index outcome for every gate in the fleet — success
and failure alike, same shape as the resolved value on full success — so a
caller can see which OTHER gates landed even when the call as a whole
throws. `index` matters because two DIFFERENT gates can share the same
identity string (e.g. two gates for the same rwx `agent`, a realistic fleet
shape) — `gate` alone can't tell them apart, `index` always can. The OTHER
gates' adds still landed on any rejection; a rejected gate's own state is
exactly what its own `add()` leaves on rejection (unchanged).

`gates` must be a non-empty array of distinct gate-like objects. Acceptance
is a BRAND check, not `instanceof Gate`: each element must carry the
global-registry symbol `Symbol.for("bareguard.Gate")` (stamped,
non-enumerable, in every `Gate`'s constructor) plus a callable `add`.
`instanceof Gate` alone would wrongly reject a genuine `Gate` instance
constructed from a SECOND copy of the `bareguard` package in the same
process (e.g. two different installs/versions deduped separately by two
dependencies of a fleet-managing app) — `instanceof` cannot see across
module-copy boundaries, but `Symbol.for` resolves to the identical symbol
across them, so a real cross-copy `Gate` is recognized correctly. A
duplicate gate OBJECT in the array (`===`) is still rejected outright
(conservative: silently double-adding to the same gate is a more surprising
failure than a loud, synchronous rejection before anything is attempted),
and this and every other shape check runs BEFORE any gate is touched.
`entries` is read exactly once (the same own-props-only,
hostile-getter-safe copy `add()` itself uses) and the identical resulting
snapshot is handed to every gate's own `add()` call — no gate ever re-reads
the caller's raw object. Pure orchestration over the existing `add()`
primitive (it makes no new admission decision of its own) — but it IS its
own `primitives.json` entry as of 0.18.1, alongside `Gate#add`,
`Gate#rwxTools`, and `Gate#readAudit`: the manifest is read by the AI that
BUILDS a harness, not the running agent (which never holds a `Gate`
reference either way), and a harness-only fleet call is exactly the verb
that builder reaches for.

```js
import { addToGates } from "bareguard";
const summary = await addToGates([searcherGate, bookerGate], { "site.search": "r" });
// summary = [{ index: 0, gate: "searcher", ok: true }, { index: 1, gate: "booker", ok: true }]
```

### `budget.resources` accrual by letter (§23.10)

"rw, but at most N writes across the whole run family" is the existing
`budget.resources` cap-map, keyed by letter: `budget: { resources: { w: 20 } }`.
In rwx mode the **gate accrues the count itself** — it does not rely on the
caller supplying `result.counts`. Verified: with `budget.resources: { w: 2 }`
and `tools: { write: "w" }`, two `check()`+`record()` round trips on a
`write` action allow; the third `check()` halts with
`rule: "budget.resource.w"` — the caller never passed `counts` at all. The
cap is kept **separate from the letter string** (`"rw-"` + `{ w: 20 }`, never
`"rw+20"`), and N is the family's total across every helper sharing the
budget file, not N per child.

## Rubric: signed checks that gate an advance

bareguard never runs an LLM; it checks deterministic facts against declared, enumerated rules. Reach for the rubric when a step must not be called "done" until its output passes checks the human signed in advance (word caps, headings, phrases carried, a lint count not worse than baseline), and the agent must not be able to talk its way past them. It is **not** for judging meaning: that stays the caller's job (`gate.annotate` carries a caller-computed fact).

Every rule, what it checks and what turns it red: [rubric-rules.md](https://github.com/hamr0/bareguard/blob/main/docs/product/rubric-rules.md).

**Roles.** The *runner* (you, the harness) drafts the spec, takes measurements and calls `gate.checkStep`. The *human* signs `rubricSha(spec)` before and accepts after. *bareguard* grades and gates. The agent never holds the rubric, `gate.checkStep` or `gate.recordAccept`; it only sends the advance action.

**Call shapes** (signatures, not a runnable script; the runnable example is at the end of this section).

```text
// import { createRubric, rubricSha, rubricVocabulary, renderGaps, checkStep, quoteIn, numbersInQuote, Gate } from "bareguard"
// table helpers (RULED #82): checkTables, runTableChecks, checkSchema, claimSchema, groundedValues, groundedLiterals (see the cells section below)

createRubric(spec)                       // validate; throws on an unknown check, bad shape, unsigned/tampered spec
rubricSha(spec)                          // the fingerprint the human signs
new Gate({ rubric: { spec, sha256, advanceOn: ["step.done"] }, runId, audit: { path } })
await gate.checkStep(checkpoint, output, { measurements?, items?, inputs?, outputBytes? })
                                         // -> { verdict, gaps, fault, full, rubricSha, outputSha }
gate.drainGaps()                         // SYNC read-and-clear: the WORKER view for the retry
await gate.check({ type: "step.done", checkpoint, outputSha })   // the advance
await gate.recordAccept({ checkpoint, outputSha, by, at?, askId? })  // HARNESS-ONLY, accept: "later"
```

`gate.drainGaps()` returns the gaps of every checkpoint that went red since the last drain (it clears on read). A failing check yields one gap, except `sectionWords`, which yields up to 20 (`itemsTotal` has the true count); each gap's own `items`/`keys` list is also capped at 20. A rubric with many checks can still drain a large list, so clip it, or `renderGaps` it, and bound the result before putting it in a retry prompt. The audit line is bounded on its own (8 gaps plus `gapsTotal`).

Forgiving headings (the default) ignore case, a trailing `:`, the `#` run and ONE leading ordered-list marker (`## 1. Work History` matches the section `Work history`; `2) `, `10. ` too, but not `2024 results`, `1.5 Skills`, `1.Work` or `a) `); the strip applies only to `#` heading lines (a name matches either the plain or the marker-stripped heading text), so a bare numbered line like `2. Summary` does NOT satisfy `Summary`, and signed names are never stripped (a signed `1. Intro` matches `## 1. Intro` or a bare `1. Intro`, not `## Intro`). `strict: true` still compares the exact text after `#{1,6}` + spaces, so a numbered heading does not match an unnumbered strict name.

Two shape rules are ported from fwdloop's closers: `sectionWords` (`field`, `names`, `wordsPerSection: N`) reds each found section whose own words fall outside `ceil(N*0.8)..floor(N*1.2)` (pair it with `sectionOrder`: a missing section is not measured), and `allowedKeys` (`keys`) reds an object output that carries an own key outside the signed list (a model hiding its answer in an unchecked field; strip `done`/`blocker` first). `renderGaps` renders their gaps as plain sentences (`<section>: <words> words, about <asked> asked (<lo>-<hi>)`; `artifact has key(s) "lines" besides "text"; the check reads "text" only, so put the whole answer in "text"`; extra keys are JSON-escaped, and an over-20 list adds ` and N more` after the keys, or after the last section sentence).

`carriesAny` (`field`, `phrases`, `strict?`) is the any-of sibling of `mustCarry` (all-of, plain substring): green when at least ONE phrase appears on word edges (the characters around the match are the text edge or not a letter/mark/digit, so `hang` misses "hanging" and "change" but hits "hang-up", "(hang)", "HANG:"; no stemming, list each word form). Case-insensitive; `strict: true` also needs the exact case. A single space in a phrase matches any whitespace run, newlines included; everything else is exact. Phrase and text are compared in Unicode NFC, so the same text written composed or decomposed matches (not look-alike letters); a base character followed by more than 30 combining marks stays as written. So a `carriesNone` that was green on a differently-composed spelling is now red. 14 rare symbols (U+2ADC, U+1D15E to U+1D164, U+1D1BB to U+1D1C0) can lose a match: NFC splits each into a symbol plus a mark, so a phrase right after one no longer starts on a word edge. `mustCarry`, `blockLines`, `cited` and formula `equals` compare characters as stored. Phrases: 1 to 50, each at most 200 UTF-16 units (an astral character such as 𝐀 counts as 2), starting and ending with a letter or digit, only single ASCII spaces, no case-fold duplicates (a combining mark is neither a letter nor a digit, so type an accented phrase composed: one ending in a decomposed accent is refused, though a composed one matches both spellings) (else `createRubric` refuses at `phrases` for list faults: empty, over 50, case-fold duplicate, or at `phrases[i]` for item faults). Red is a gap of kind `none-found` with `phrases` (the signed list, at most 20, `itemsTotal` when cut), distinct from `mustCarry`'s `missing`; `renderGaps` gives `none of these words appear in "body": "crash", "hang"` (plus ` and N more`). The result's `full.matched` is always present: one `{ check, phrases, phrasesTotal? }` per GREEN `carriesAny` check (the signed phrases found, in signed order, at most 20); it is not in `gaps`, the audit line or the humanChannel ask. Cost: no work cap and no `too-many` gap. The field is lowered, put in NFC and its whitespace runs collapsed once, then every phrase is searched by KMP (never re-reading the text), so the work is about (2 normalizations + 2 x phrases) x field length: linear, growing in proportion to field length x number of phrases, for any input, with no superlinear case. Strict re-scans the raw text for phrases the forgiving pass found, so it can take up to about twice as long when phrases are found. Each candidate match whose edge characters are non-ASCII (e.g. `İ`, accented letters) costs more to check than an ASCII edge. Bounding the field (output) size is the harness's job, because `gate.checkStep` holds the gate's ordering lock while it runs.

`carriesNone` (`field`, `phrases`, `strict?`) is the inverse of `carriesAny` (RULED #76): the same matcher, case rules and phrase rules, green when NO phrase appears on word edges. Red is `present` with `measured` (how many phrases were found), `limit: 0` and `items` (the found signed phrases, signed order, at most 20, `itemsTotal` when cut). Linear, no work cap.

`in` / `notIn` (`field`, `values`, `ignoreCase?`; RULED #74) compare the whole string field with the signed `values`, exact and case-sensitive by default (`===`). The optional boolean `ignoreCase: true` compares `toLowerCase()` of the field with `toLowerCase()` of each value instead: still a whole-value match (no trim, no Unicode normalisation, no punctuation stripping, so `Approved.` never matches `approved`; a composed and a decomposed `é` stay different). `toLowerCase` is context-sensitive for Greek capital sigma (a field `ΟΔΥΣΣΕΥΣ` folds to a final `ς`, so sign the final-sigma form). With `ignoreCase: true`, signed values equal after the fold make `createRubric` refuse at `values`, and a non-boolean `ignoreCase` is refused at `ignoreCase`; absent or `false` changes nothing, including the `rubricSha`. Red kinds and gaps are unchanged (`not-in` / `forbidden`, with the field and signed values as written). `rubricVocabulary.rules.in.example` and `.notIn.example` are worked examples.

`jsonValid` (`field`; RULED #75) is green when `JSON.parse` accepts the string field (any JSON value). Red `not-json` when it throws (a leading BOM, U+FEFF, is not whitespace to `JSON.parse`, so a field that starts with one is red), with no field text in the gap; no depth cap of its own, so deeply nested valid JSON is green. `maxParagraphs` (`field`, `value`; RULED #77): a paragraph is a maximal run of non-blank lines (blank = `trim()` is empty; lines break on `\n` and `\r\n` only, so a lone `\r` joins lines and `"a\r\rb"` is one paragraph), red `over` (`measured`, `limit`, `direction: "at-most"`). `maxLineWords` (`field`, `value`; RULED #78; no `strict`): words per non-blank line, counted like `maxWords` (a leading `#` run is not a word) and one leading list marker (bullet or ordered) is not a word either (the marker is stripped at the line start first, then a `#` run after it is not a word: `- ## a b` = 2, `## - a b` = 3; a lone `\r` joins lines); red `over` carries the worst line's count as `measured`, no line text.

`itemShape` (RULED #83; `field`, `minItems?`, `maxItems?`, `fields`) is like a Pydantic model, a Zod strict object, or a JSON Schema object with `properties`, `required` and `additionalProperties: false`, applied to each item of a list; it checks the SHAPE of a list of items in the output, never wording or truth (pair it with `cited` for truth, and with `jsonValid` when the list arrives as a JSON string: a string field is `not-a-list`, never parsed). `fields` maps a field name to `{ kind, required?, ...options }`; `required` means present only, and null is `wrong-type`, never absent. Kinds: `text` (`minChars`/`maxChars` in code points, `minWords`/`maxWords`), `number` (`min`/`max`/`gt`/`lt`, `fromText: true` also reads a string, or `quantity: { unit?, decimal? }` reads ONE number out of a sentence-like string such as "828 m (2,717 ft)" with unit "ft": whole-piece unit match, the number just before it, red on none/unclean/two different values or on any earlier piece before the number that holds a digit and no letter after cleaning ("5%", "$5", "5-6" count) and is not cleared ("2 to 3 cm", "1 234 kg", "2 up to 3 cm"; cleared only by a separator and a letter piece between, as in "94 ft (29 m)"; another occurrence's own number never counts); a bare JS number is accepted as is, except when `unit` is signed (RULED #90): then it is `bad-number`, because it carries no unit; with no `unit`, a trailing `.` `,` `;` is stripped from each piece and nothing else, so "The answer is 5." reads 5 and "(5)" stays red; refused together with `fromText`; every red is `bad-number`), `oneOf` (`values`, `ignoreCase`), `money` / `date` / `time` (the whole trimmed string must read as exactly ONE value, by the same readers and signed forms as a `cited` decide; a string over 200 characters is red), `url` (absolute http/https), `boolean` (JS `true`/`false` only, `equals?`), `object` (nested `fields`, at most 2 object levels) and `list` (`of` a scalar kind, `minEntries`/`maxEntries`, `unique`). `min`/`max` are inclusive, `gt`/`lt` exclusive. A red is one gap: whole-field `missing`, `unreadable`, `not-a-list`, `too-many` (over 100,000 items), `count-under`, `count-over`, `too-many-entries` (RULED #91: over 1,000,000 list entries in total in one check, every `list` field of every item counted, a shared array once per place; `measured` = the running total when the walk stopped, `limit` 1,000,000; the walk stops at the first list past the cap and only this gap is returned; checked after the count reds of the item list), or one `item-shape` gap whose `items` are `#<i>:<path>:<reason>` strings (up to 20, `itemsTotal` when cut) carrying names, counts and bounds, never the worker's values (an unknown key is named, clipped to 120 characters). A signed field name holds none of `.` `:` `[` `]` and is not a reason word; `rubricVocabulary.rules.itemShape.fields.fields` lists them (`reservedNames`, `nameForbiddenChars`, `nameMaxLength`). Cost is linear in the output; no regex is built from it. Three more options (RULED #85), deny-only, adding reds to the same gap: `compare: [{ field, op, to }]` (`=`, `!=`, `<`, `<=`, `>`, `>=` between two number / money / date / time fields of one item, dotted paths into objects allowed; a side that did not parse is skipped, a side red only on a bound is still compared; red `#<i>:<field>:compare-failed:<op>:<to>`, or `compare-unlike` for money read in two currencies), `requiredWhen: { field, in, ignoreCase? }` on a field (required only when a sibling text / oneOf field holds one of the values; red `#<i>:<path>:missing-when:<trigger>`), and `uniqueBy: [{ fields, ignoreCase? }]` (no two items share the key; red `#<j>:duplicate-of:<i>:<k>` naming the FIRST holder). Reserved field names: `compare-failed`, `compare-unlike`, `missing-when`, `duplicate-of`. Per-kind detail and every reason: `docs/product/rubric-rules.md`.

`listItems` (`field`, `value`; no `strict`) is green when the field holds EXACTLY `value` outer list items. An item line, after trimming both ends, starts with `-`, `*`, `+` or `•` then a space or tab then text, or with digits then `.` or `)` then a space or tab then text; not items: plain lines, `**bold**`, `---`, `-x`, a lone `-`, `1.5 x`, `1.Work`, `2024 results`, `a) X`. Outer = the item lines at the SMALLEST indent among all item lines (indent = the leading characters `trimStart` removes; space, tab and NBSP count 1 each, tabs are not expanded, so `"\t- a\n  - b"` is 1); a non-item line never sets that indent, and bullet and number marks count alike. Red is `under` (`direction: "at-least"`) or `over` (`direction: "at-most"`) with `measured` and `limit`; zero items is `under` with `measured: 0`. A missing, unreadable or non-string field gives `missing` / `unreadable` / `wrong-type` with `limit` only and no `direction`. Limits: it reads lines, not markdown, so marker lines inside a ``` fence count and `> - a` block-quote lines do not; `value` is an integer >= 1 ("exactly 0" cannot be signed); a no-break space after the mark is not an item; lines break on `\n` and `\r\n` only, so a lone `\r` joins lines. Cost: one linear pass over the lines, no regex on the text.

`maxListItems` and `minListItems` (`field`, `value`; no `strict`; ruling #81) are inclusive bounds on the same outer item count `listItems` measures: item lines and the outer-only reading are identical, so sub-bullets never count. `maxListItems` is green when the count is <= `value`, else red `over` (`direction: "at-most"`); `minListItems` is green when the count is >= `value`, else red `under` (`direction: "at-least"`); both carry `measured` and `limit`. Zero items is green under `maxListItems` (0 <= `value`; there is no "no list" red, pair with `minListItems` `value: 1` to require a list). `maxListItems` accepts `value: 0` ("no bullets"); `minListItems` is an integer >= 1, and a negative or non-integer value throws in `createRubric`. A missing, unreadable or non-string field gives `missing` / `unreadable` / `wrong-type` with `limit` and `direction`, like `maxWords`. For "more than N" or "fewer than N" the caller converts to an inclusive bound.

`cited` also has a deterministic work cap (no clock): if the distinct non-empty normalized quotes exceed `floor(128 MiB / normalized source length)` (25 at the 5 MiB source cap, 1,024 at 128 KiB), the check is red `too-many` `{measured, limit}` before any search; identical normalized quotes count once. The constant is `rubricVocabulary.bounds.quoteWorkMax`. The work cap counts DISTINCT NORMALIZED quotes, so many large raw quotes that normalize to the same text are not capped by it; the cost stays linear in the total input, but cap the model's output size before calling `checkStep` (a harness job; bareguard sets no output cap, and the 5 MiB `cited` source cap is a sensible ceiling), because `gate.checkStep` runs inside the gate's ordering lock (the pure `checkStep` does not), so a huge output delays every other `gate.check` on that gate.

`cited` can sign an optional `decides` list (at most 10 deterministic decides, value or presence, the same shapes as the decide core) and then binds each claim to its quote with typed values. A claim is `{ claim, quote, values? }`; `values` is a plain object keyed `d<j>` (`j` = the 0-based index in the WHOLE `decides` list, presence decides included: with a presence decide at index 2 the next value decide's key is `d3`; a presence decide's own key, `d2`, is `claim-value-unknown`) holding one bare string of that decide's kind: `"59"` (no symbol, no unit), `"2026-11-12"`, `"9:27 AM"` or `"09:27"`. Per claim, in order: `quoteIn` first (a miss is `quote-not-found` and nothing else runs), then a normalized quote over 4000 characters (`rubricVocabulary.bounds.quoteMaxChars`) is `quote-too-long`, then every decide on that ONE quote (items `#<i>:d<j>:<kind>`), then the binding (each value decide's `values.d<j>` must EQUAL the value extracted from the quote: `claim-value-missing` / `-malformed` / `-mismatch` / `-unknown`), then `numbersInQuote`. Equality is canonical and exact (`09:27` equals `9:27 AM`, `59` equals `59.00`, `9:27 PM` does not equal `9:27 AM`) and mismatch items show the canonical forms of both sides (`#0:d1:claim-value-mismatch:21:27!=09:27`), not the worker's spelling. Only `values` are canonicalized: `numbersInQuote` still runs on the claim TEXT, so the text must spell numbers as the quote does (quote `9:27 AM`: text `9:27 AM` is green, text `09:27` is red `#0:numbers:09`). Presence decides need no value; a number-free claim is fine. A presence decide `{ phrases, any?, edges? }` is all-of substring by default (red `#<i>:d<j>:phrase-missing:<phrase>`); `any: true` is green on at least one phrase (red `#<i>:d<j>:none-found`, no phrase in the item); `edges: true` matches on word edges like `carriesAny` (but `cited` compares characters as stored, without NFC) (`Changed` is not found in `unchanged`; phrases then start and end with a letter or digit, single ASCII spaces only, unique ignoring case); both must be booleans; a green any-of gives a `phrase` span per found phrase. A check that signs no `decides` behaves as before for claims without `values`; the only change is that a claim carrying `values` is red there (`#<i>:d<j>:claim-value-unknown` per key, or `#<i>:values:claim-value-malformed` when `values` is not a plain object), since no decide exists to bind. A pass is plain `green`, never `soft-green`. A value decide may omit `op` (a bind-only decide: it judges nothing, it ties the claim's value to the quote; `value`, `lo` and `hi` are then refused at `createRubric`, and the claim must still carry `values.d<j>`). Bind-only WITHOUT an `anchor` is a membership test: the quote may hold any number of values of the kind and the claim's value must canonically equal ONE of them (`Alaska 8:15 AM $389 Nonstop` with `{valueKind:"money", currency:"$"}`: `"389"` green, `"199"` red `#0:d0:claim-value-mismatch:199!=389`); the item lists the quote's values in quote order, each clipped to 120, at most 20, ending `,...(<total> in all)` when cut (all values are checked, only the list is bounded; the listed values and the total are DISTINCT, in first-occurrence order); no value of the kind is `value-none`, any malformed token is `value-malformed`, and `value-many` never fires. Membership cannot tell which field of the quote a value is (a price and a fee that happens to equal it both pass): where the field matters, sign an `anchor` (then the one value after it is compared, as for a condition decide). A decide WITH `op` reads exactly one value of the kind, else `value-many` / `value-none`. MONEY FORMS: a money decide signs `currency` (`"$"`, `"€"` or `"£"`, or a list of 1-3 unique ones) and/or `unit` (a string, or a list of 1-10 unique non-blank strings of at most 100 characters); at least one is required and both are allowed (neither is refused at signing, naming `decides[j].currency`; both are still refused on any non-money kind and on `text`). The decide's values are the tokens in ANY signed form, in quote order, each form keeping its own grammar (symbol glued: `$43`; unit: number, exactly one space, the exact case-sensitive unit, not followed by an ASCII letter); a numeric run read by two forms (`$43 US dollars`) is ONE token. An unanchored money `op` decide whose 2+ tokens ALL share one canonical amount (`$43` and `43 US dollars`, or `$43` twice) reads as ONE price and the condition runs on it; different amounts (`$43` and `44 US dollars`) are still `value-many`. Other value kinds are unchanged (a repeated equal value is still `value-many`). Bind-only membership works over the union of forms. Limit: the collapse compares the amount only, not the form, so with a mixed list like `currency: ["$","€"]` the quote `€43 or $43` reads as one price. A code before the number (`USD 43`) and `US$43` are not read (`US$43` is `value-malformed`). Page forms (#68), each opt-in by what the decide signs: `decimal: ","` on a `number` or `money` decide reads the comma-decimal grammar (`1.234,99`, `12 832,99`, `649,99`; thousands mark `.` or a single space; default `"."` is unchanged and a claim value containing `,` is then `claim-value-malformed`), so `43,50 €` reads with `unit: "€"`; a signed `currency` symbol (`$`, `€`, `£`) also reads glued AFTER the digits (`499€`, `29,99€`), while a symbol after a space is the `unit` form, and a currency symbol on both sides (`$43$`, `$43€`, signed or not) is `value-malformed`. A space-grouped run can swallow a preceding 1-3 digit token under `decimal: ","` (`Zimmer 3 120€` reads 3120): an `anchor` ending before the swallowed token (`Zimmer`) still reads 3120; only one ending right before the price (`Zimmer 3`) reads 120. A `date` decide signs `lang` (`en de fr es it pt nl`) or its own 12 `months` (mutually exclusive) to read `21 October 2026`, `13. Oktober 2026`, `5 de octubre de 2026` (es/pt) and, for `en`, `September 29, 2026`; an absent `lang` reads ISO `YYYY-MM-DD` only, and the claim value stays ISO. Take forms from the real captured page, never imagined; bareguard matches only what was signed. Reordering a `unit` list changes `rubricSha`. The value kind `text` (`{ valueKind: "text", anchor? }`, bind only) ties a word, not a number, to the quote: it refuses `op`, `value`, `lo`, `hi`, `currency` and `unit`, extracts nothing, and the claim's `values.d<j>` is a non-empty string of at most 200 UTF-16 units after trimming and collapsing whitespace. Both sides are compared lower-cased with `toLowerCase()` (not full Unicode folding: `ß` is not `SS`). Without an `anchor` the value must appear in the quote as a whole-token sequence (the characters before and after it are absent or not a letter, combining mark or decimal digit; punctuation, `_` and spaces are boundaries, except that a `.` or `,` with a decimal digit on both sides holds a number together, so `0.41` is not in `0.41.0`, `3` not in `3.5`, `1` not in `1,234`; likewise a `-` with a decimal digit before it and a letter or digit after it, so `0.41.0` is not in `[0.41.0-rc1]` and `2026` not in `2026-10-12`; one qualifying occurrence is enough); with an `anchor` (found exactly once, else `anchor-missing` / `anchor-ambiguous`) the value must start right after it (whitespace skipped) and end on that same boundary. Limit: an anchored `text` WITHOUT `until` is a prefix read, so a whole-token prefix (`San Francisco` for `San Francisco International Airport`) or an overlong run passes. Sign `until` (allowed only on an anchored `text` decide; refused anywhere else, naming the path) to close it: the field is the quote between the anchor and the FIRST `until` after it (none = decide red `#<i>:d<j>:until-missing`; empty field = `value-none`), and the claim value must EQUAL the field case-insensitively, else `#<i>:d<j>:claim-value-mismatch:<claim>!=<field>`. The anchor is trimmed, `until` is not (a signed `" at"` keeps its leading space). LABEL WORD EDGES: a signed `anchor` (value decides too) and `until` match only where their word-character edges sit on a token boundary (a label starting with a letter/mark/digit needs a boundary before it, one ending in such a character needs a boundary after it, digit glue included); a non-qualifying occurrence is skipped (it does not count toward `anchor-ambiguous`; for `until` the search goes on), and punctuation or space edges (`Total:`, `" at"` start) are unaffected. Digit-glued anchors are kept strict on purpose (unsure = red): signed anchor `From ` is trimmed to `From`, so quote `From59` is `anchor-missing` (0.22.0 read `59`), `From 59` is still ok, same for `Price12` / `Qty3`; sign the anchor against a page that puts a space or punctuation after the label. So `" at"` does not match `" attendant"` and anchor `Leaves` does not match inside `Leavesley`. Real-data limits: text `8:15` inside `8:15-9:47` is red (glued; time membership on `8:15-9:47 AM` still finds both), `2026` inside `2026-10-12` is red, `W-2` / `BA-4` (letter before the hyphen) are not glued, so the whole token and its parts (`W`, `2`, `BA`, `4`) are all green, `MS791` vs `MS791-B` is red; a field containing the `until` string is cut at the first qualifying match (`Stratford at Avon Airport` with until `" at"` gives `Stratford`); a membership or bind-only decide is red `value-malformed` if ANY token of the kind in the quote is malformed (e.g. `9:27 AM or 9:27AM`): sign an `anchor` to scope past noisy text. Quote `Leaves San Francisco International Airport at 9:27 AM`, anchor `Leaves`, until `" at"`: `"San Francisco International Airport"` green, `"San Francisco"` red. A miss is `#<i>:d<j>:claim-value-absent:<value>` (the normalized value, original case, clipped 120); no regex and no wildcards, and a value containing `**` or `__` can never be found (the quote loses those, the value does not). Time spelling is strict: lowercase `am`/`pm` and no-space `9:27AM` are malformed in both claim and quote (a site that writes them needs a different decide), and a quote's `v0.41.0` does not match the claim `0.41.0` (`v0` is one whole token; claim `v0.41.0`). `text` and op-less decides exist only under `cited`.

`full.evidence` (RULED #66) is how a harness highlights what a `cited` check with `decides` read. `result.full.evidence` is an array of `{ check, claim, text?, spans, spansTotal? }`, one per claim (green or red) of each such check, in check then claim order; `claim` is the index into the claims array you passed, `check` the signed id, `text` the normalized quote (whitespace collapsed, `**`/`__` removed, trimmed; omitted for a malformed claim, always, and when the quote is over 4000 characters). Each span is `{ decide, role, start, end, canon?, matched? }`: `decide` is the index in the whole decides list, `role` is `anchor|value|currency|unit|until|phrase`, and `text.slice(start, end)` is the highlighted string (UTF-16 offsets, half-open). A bind-only membership decide lists every token of the kind with `canon`, and `matched: true` on the one equal to THIS claim's `values.d<j>`. Only what was located gets a span (a missing anchor or phrase has none; an ambiguous anchor marks every occurrence); a claim whose quote was not found, empty, malformed or too long has `spans: []` (a malformed claim's entry is `{ check, claim, spans: [] }` with no `text`; its raw quote is never read for evidence). Every span is a position from the read the check made; a case-folded span (presence phrase, `text` value) is mapped back to the quote even after or inside `İ`, and only an edge inside one `İ`'s two-unit lower-casing is left without a span. Offsets index the normalized quote, not the raw page, and point inside the claim's quote, not the page; presence and membership cannot say which occurrence is "the right" one, only an `anchor` can; `numbersInQuote` has no spans. At most 100 claims per check get entries (`full.evidenceTotal` = all entries in the call, present only when some were cut) and 50 spans per entry (`spansTotal`). It is never in `gaps`, the audit line or the human ask event.

`quoteIn(quote, source, opts?)` and `numbersInQuote(claim, quote)` are gate-less helpers (no Gate needed; `cited` uses them internally). `quoteIn` defaults to substring containment after whitespace collapse and `**`/`__` removal, blind to line and format. `{ wholeLines: true }` switches to whole lines: each line is compared by equality after one leading decoration is stripped (`/**`, `*/`, `*` + space or a lone `*`, `//` only at line start, `#` only as a lone `#` line or before a space or tab, so `#include` stays whole), and the quote's lines must be a CONTIGUOUS run of source lines, in order. Empty and decoration-only lines are skipped on both sides when checking adjacency, so a doc block's blank ` *` line may be left out or included. In a MIXED quote the decoration-only lines are skipped too, so a quote's `/**` or `*/` lines are not required to appear (`/**\nfoo\n*/` matches a source `foo`); only the substantive lines are proven. Residual risk: a quote that is ENTIRELY decoration (`/**`, `*`, `#`, `*/`, `//` alone) matches any source holding such a line and proves nothing about where it sits; a caller that needs location must check it itself. A bad or hostile `opts` (throwing getter or Proxy) means the default mode; it never throws.

**`cells`, `table` and `diff`: checks computed over table rows you hand in** (RULED #67, `docs/product/cells-prd.md`). The caller parses the file (CSV/xlsx, quotes, `"1,200.50"`) and passes typed rows in `opts.tables[name]`, LOCKED like a `cited` source (hamr 2026-10-22): the table a check reads (`table`, or a `diff`'s `before`) must be named in `spec.inputs` as `{ name, sha256: tableSha(table) }`, `createRubric` refuses a check whose table is not, and at check time a table that does not hash to its signed sha256 makes the check `stopped` (`fault.kind` `missing-measurement`, detail `table <name> does not match its signed sha256`). `tableSha(table)` (primitive) is sha256 over a canonical form of the header and each row's `rowNumber` and `cells` (so a changed cell, a changed rowNumber, a reordered row or a changed header all change it); it is over the typed rows, not the raw file; for a value that is not a valid typed table (or is over the size cap) it returns `null`, never throws, and `null` cannot be signed. A `diff`'s `after` table is the artifact being checked, so it is NOT signed: it comes via `opts.tables` unlocked. The rows are passed in `opts.tables[name]`: `{ header: string[], rows: [{ rowNumber, cells: string[] }] }`, every cell a string, `rowNumber` an integer >= 2 (sheet-style: the header is row 1) and strictly increasing (gaps are fine, so a delete need not renumber), one cell per header, no duplicate header. A missing or malformed table makes the check `stopped` (`fault.kind` `table-invalid`); a signed column or row the table does not have, or any signed field that cannot apply, is `stopped` `check-invalid`; an unexpected exception is `stopped` `exception`, never green. The signer picks the `op`, the columns, the conditions and the formats; the step supplies VALUES only (a claim object in the output field named by the signed `claim`), and bareguard recomputes and compares. There is no free formula language (the one exception is the signed, closed formula tree below), no regex and no clock. `cells` reads (the claim shape per op is in `rubricVocabulary.rules.cells.ops[op].claim`), `table` has no claim (shape checks and row math), `diff` compares a `before` and an `after` table aligned by a signed `keyColumn`.

- **`cells` ops:** `count`, `countEmpty`, `countIf`, `sum`, `sumIf`, `average`, `averageIf`, `median`, `min`, `max`, `found`, `lookup`, `rows`, `topN`, `uniqueCount`, `duplicates`, `groupTotals`, `percentOfTotal`, `band`, `daysBetween`, `daysSince`, `earliest`, `latest`, `rowCount`. **`table` ops:** `allNumbers`, `allDates`, `noEmpty`, `noDuplicates`, `rowCount`, `rowMath`, `noEmptyRows`. **`diff` ops:** `onlyColumnsChanged`, `untouchedIdentical`, `rowsAdded`, `rowsDeleted`, `newColumnRule`. A need that maps to no op is red at drafting: `createRubric` throws on an unknown op, an unknown field, a field the op does not take, an unknown `cmp`, a bad `asOf`, a bad date format, overlapping bands, or a negative `tolerance`.
- **Signed formula tree** (RULED #93, `docs/product/cells-prd.md` §14, released in 0.45.0): for a rule the fixed ops cannot say, `cells` op `formula` (claim `{ rows }`, or `{ value }` with `aggregate: { fn, column? }`) and `table` op `formulaAll` (true on every row, red `formula-failed` lists row numbers). `where` is one typed boolean tree of closed nodes (`col`, `num`, `percent`, `date`, `agg`; `plus minus times divide percentOf daysBetween`; `gt gte lt lte eq`; `equals containsPhrase isEmpty`; `and or not`), at most 64 nodes and depth 8. Exact fraction math. A blank or unreadable cell or a divide by zero is UNKNOWN (not true, not false). An unreadable cell or divide by zero that decides a row is red `unreadable-cell` / `div-zero` in both ops; a blank is quiet in `formula` and red in `formulaAll` unless `allowEmpty`. One opt-in exception (RULED #95, released in 0.46.0, cells-prd §15): a `formula` check may sign `unreadable: "skip"` (refused with `aggregate` or an `{ agg }` leaf, and on every other op). A row undecided only because of unreadable cells that hold no digit (`\p{N}`) or are exactly `#DIV/0!` after trimming, with no divide by zero among the causes, in columns where some cell in range reads, is then left out (a claim naming it is `rows-extra`) and listed as `skipped: [{ row, column, kind: "unreadable" }]` in `formulaRows` and `full.matches` (`skippedTotal` when cut; never cell text); any other unreadable cell is still red. Blank cells are not listed there: an `unknown` row that neither `skipped` nor `bad` of `formulaRows` names was left undecided by blanks alone (`full.matches` has no `bad`, so use `formulaRows`). An error text in a text test is decided, not skipped. Set it only with the person's consent, never from a drafter (`checkSchema` never offers it), and show them the skipped cells. Sign the right `decimals` / `dateFormats`: skipping can remove the only red on a sheet whose format is signed wrong but still reads. `equals` grounds ignoring case but matches exactly, so a case mismatch gives `{ rows: [] }`: show the rows to the person. `result.full.matches` lists the true and unknown rows (never in gaps or audit). A drafter is offered the tree by `checkSchema({ ..., formula: true })` only (without it the schema is the 0.44.0 one). `formulaRows(check, tables, inputs?)` returns the same rows with no claim; `groundedLiterals(check, text, words?)` walks the tree (a `%` number grounds only a `percent`; number words come from you). `containsPhrase` matches in Unicode NFC (`equals` stays exact). A check estimated before any math above 5,000,000 units of work (rows in range, tree, cell lengths) is red `formula-too-large`, and `formulaRows` returns that kind; never a partial answer. `checkTables` does not apply this limit (it can return `[]` for a check that will always be `formula-too-large` on that table): run `formulaRows` on the real table before signing. `rubricVocabulary` always lists `formula` / `formulaAll`, while `checkSchema` offers them only with `formula: true`, so read the op list a drafter may use from the schema's `op` enum, not from the vocabulary.
- **Reading a cell as a number (SemVer surface).** Optional sign, then an optional glued currency symbol `$`, `€` or `£`, then digits with `,` only in proper thousands groups (`1,200` yes; `1,20` and `1,2,3` no), then optional decimals: `-$5` and `$1,200.50` are read; `$-5` (the symbol must sit directly before the digits), `$ 5`, `USD 5`, `.5`, `5.`, `1e3`, `12%`, `0x10`, `Infinity` and accounting `(500)` are not. Surrounding whitespace is ignored. A non-blank cell that does not read is red `unreadable-cell` (items `row:Column`), never skipped and never guessed, with one exception: a `formula` check that signs `unreadable: "skip"` leaves out, and names, a row whose unreadable cells hold no digit or are exactly `#DIV/0!` (above). CLAIMS ARE STRICTLY TYPED (hamr 2026-10-22: strict for spreadsheets): a claimed number is a finite JS number, so `{ value: "17" }` and `{ value: "5,516.64" }` are red `claim-malformed` (every numeric claim: `value`, `values` of `topN`, `totals[].total`, the `days` map values, numeric `keys`); `found` claims a boolean; text claims (`lookup` text, `duplicates` values, group names, band names) and date claims (`earliest`, `latest`, date `lookup`, in the column's format) are strings; `rows` are integers; the keys of the `days` / `bands` maps are digit strings (`"2"`, as JSON object keys are) with number / string values.
- **Blanks and whitespace.** Surrounding whitespace is ignored when a cell (or a claimed date) is read as a number or a date (`" 5 "` and `"2026-10-01\n"` read). Blank = whitespace only. `sum`, `average`, `median`, `min`, `max` and `groupTotals` skip blanks; a blank never satisfies a number or date condition; `count` counts non-blank cells and `countEmpty` blank ones. Over zero numbers `average`, `median`, `min`, `max` are red `no-values`. In row math (and the per-row `band` / `daysSince`) a blank operand is red `empty-operand` unless the check signs `allowEmpty: true` (row math then reads it as 0; the per-row ops skip the row, so the claim must leave it out); a blank result cell is red `result-empty`; dividing by 0 is red `div-zero`. `allNumbers` / `allDates` count a blank as a violation unless `allowEmpty`.
- **Conditions** (`where`, 1-20, ALL must hold; there is no OR): `gt gte lt lte eq` and `between` (inclusive) take finite numbers; `before` and `after` (strict), `dateBetween` (inclusive) and `dateOn` take `"YYYY-MM-DD"` strings and need a `dateFormats` entry for the column; `equals` is exact text (no trim, no case folding, no wildcard); `empty` / `notEmpty`. `range: { from, to }` limits the rows by row number (inclusive).
- **Tolerance.** Counts, row sets, days and `uniqueCount` are exact (and refuse a `tolerance`). Float ops (`sum`, `sumIf`, `average`, `averageIf`, `median`, `min`, `max`, a numeric `lookup`, `topN` by values, `groupTotals`, `percentOfTotal`, row math) are green within an absolute 0.005 (so a claim rounded to cents passes and a cent off does not) plus a 1e-9 relative slack for float noise; a signed `tolerance` (finite, >= 0) replaces the 0.005. Unreleased (ruling #96): `sum`, `sumIf`, `average`, `averageIf`, `groupTotals`, `percentOfTotal` and `median`'s middle two are exact decimal math on the cells' text, rounded once to a JS number, before that compare. A grade differs from 0.46.0 only for numbers floating point cannot hold (large cells that cancel, more than about 17 significant digits, a total too large for a number, a `percentOfTotal` total of 0, a `tolerance` near 0 on cells that cancel); `docs/product/cells-prd.md` §16.2 lists each.
- **Dates: a closed list, signed per column.** `dateFormats: [{ column, format }]` with `format` one of `"YYYY-MM-DD"`, `"DD/MM/YYYY"`, `"MM/DD/YYYY"` (both slash forms need two-digit day and month) or `"D MMM YYYY"` (a 1- or 2-digit day, a space, the English three-letter month in any letter case, a space, a four-digit year: `22 Oct 2026`, `5 JAN 2026`; `Sept` and `October` are not read). A cell is read in exactly that format and checked against the real calendar (leap years included); `03/04/2026` is never auto-read; a cell in any other form is `unreadable-cell`. A check needs exactly one entry per date column it reads (`createRubric` refuses a missing or an unused one). Signed dates (`asOf`, condition bounds) are always `"YYYY-MM-DD"`. `daysBetween` is `to` minus `from` and `daysSince` is `asOf` minus the date, whole signed days; `asOf` is signed, never the clock. `daysSince` with a single `cell: { column, row }` claims `{ value }`; with a `column` it covers every in-scope row and claims `{ days: { "<rowNumber>": n } }`. `earliest` / `latest` claim `{ value }` as a date in the column's format.
- **Decimal style: signed per column, never detected** (RULED #89, `docs/product/cells-prd.md` §12). The number reader takes dot style (`1,250.50`). A column in European style signs `decimals: [{ column, decimal: "," }]` (`decimal` is `"."` or `","`, one entry per column, 1-50 entries, the same shape as `dateFormats`): `1.250,50`, `1 250,50` (SEP is `.` or ONE space, one kind per cell) and `12,5` read; a comma is always the decimal point, so `12,500` is 12.5 and `1.250` is 1250; `1,250.50`, `1.25`, `1.2500`, `1.250 000`, `12,`, `,5`, `1e3` and `12%` do not (red `unreadable-cell`). A column with no entry (or `"."`) reads exactly as before, and a check that does not sign `decimals` keeps its `rubricSha`. The style applies wherever the check reads THAT column as a number: `where` number conditions, `column` of `sum sumIf average averageIf median min max topN groupTotals percentOfTotal allNumbers` (and `band` without `asOf`), `found` / `lookup` / `uniqueCount` with `valueKind: "number"` (a `found` needle is read in the style too), `keyColumn` of `rows` with `valueKind: "number"`, and `a`, `b`, `result` of `rowMath` / `newColumnRule`. Signed values (`where` values, band bounds, `b.const`) and claims stay JS numbers. `createRubric` refuses a bad `decimals`, a duplicate column, an entry for a column the check does not read as a number, a column that is also a `dateFormats` column, and `decimals` on an op that reads no number.
- **`band`** (AR aging): signed `bands: [{ name, gt | gte, lt | lte }]` (1-20, unique names, no overlap, an open end allowed); the row's number (or, with `asOf`, its days since the date column) falls in one band; the claim is `{ bands: { "<rowNumber>": "<name>" } }`, names exact. A row in no band is red `no-band`. Edges are exact: with `Current` `lte: 0` and `90+` `gt: 90`, 0 is Current, 1 is `1-30`, 90 is `61-90`, 91 is `90+`.
- **`rows`** claims the matching row numbers (`{ rows: [2, 7] }`) and must EQUAL the matching set: `rows-missing`, `rows-extra`, `rows-duplicated`. The fallback `{ keys: [...] }` needs a signed `keyColumn` and is a multiset of its cell texts (`valueKind: "number"` reads them as numbers). A claim carrying BOTH `rows` and `keys` is red `claim-malformed` (item `keys`); a field set to `undefined` counts as absent. `topN` takes `{ rows }` or `{ values }` (both in one claim is red `claim-malformed`, item `values`, `undefined` counts as absent); ties at the cutoff default to `ties: "any"` (any valid pick is green, `rows-extra` / `tied-rows-missing` if not) and a signed `ties: "all"` requires every tied row. `lookup` needs a signed `keyColumn`, `keyValue` and `valueKind` and is red `lookup-not-unique` unless exactly one row matches. `groupTotals` claims `{ totals: [{ group, total }] }`, a list of pairs (a map would let the agent pick keys). `found` and `lookup` need a signed needle / key, never one the agent supplies.
- **The answer without a claim (unreleased, ruling #96):** `cellsAnswer(check, tables, inputs?)` returns what any `cells` check computes, `{ ok: true, answer, blank, tied?, unknown?, skipped? }`, or `{ ok: false, kind, ... }` with no figure; never throws. `answer` is the claim shape with every form filled and nothing cut, so a report can be filled from it, and it is green as a claim (up to the 100,000 entries a claim may hold), one form at a time: for topN (`{ rows, values }`) and `rows` with `keyColumn` (`{ rows, keys }`) the whole `answer` object as the claim is red `claim-malformed` (`duplicates` takes both forms together). `blank` lists the rows left out because the op's own column was blank. topN `rows` holds only the certain rows when a tie does not fit, with `tied: { rows, take }`. It grades nothing: use `checkStep` for a verdict. Shapes and kinds: `docs/product/cells-prd.md` §16.
- **Tables with typed cells (unreleased, ruling #97):** `opts.tables[name]` (and `tableSha`, `cellsAnswer`, `formulaRows`, `checkTables`, `runTableChecks`) also take bareoffice's `table()` shape as it is: `{ headerRow, header: [cell], rows: [{ rowNumber, cells: [cell] }] }`, a cell being a string or `{ text, kind, formula? }` with `kind` one of `text number date bool error empty none merged` (`none` and `merged` have text `""`; anything else is `table-invalid`). Before a check runs, numbers are written out (with `,` in a column signed `decimals` `","`, so 1.125 stays 1.125) and a plain `YYYY-MM-DD` date is written in the column's signed `dateFormats`; a date with a time, or a time alone, is unreadable in a date column; a date in a number column and a number in a date column are unreadable. With `headerRow`, blank rows are put back and header names may be empty or repeated (naming a repeated one is `stopped`; a `diff` needs unique names). A `none` cell (formula with no stored result: open the file in Excel and save it) or a `merged` cell (unmerge and fill in the value) is never blank: a check that reads it is red `no-result` / `merged-cell` before anything is computed, and `cellsAnswer` / `formulaRows` return that kind with `bad: [{ row, column }]`. Example: "North" merged over rows 2 to 4 would make a `sumIf` on Region count one row of three; it is red instead. `tableSha` of a table of plain strings is unchanged; number, date, none and merged cells hash apart from any string. `tableText(table, { dateFormats?, decimals? })` returns `{ ok, header, rows, noResult, merged }`, the very strings the checks see: **for reading and printing only; give the checks the ORIGINAL table, because in that text a `none` or `merged` cell looks blank.** Full contract: `docs/product/cells-prd.md` §17.
- **Typed cells: what bareguard cannot see.** A group name written once with plain blank cells below it (not merged); stale formula results (a save can change `TODAY` / `RAND`); a number's text is the STORED value, not the rounded one shown (`0.30000000000000004`); total rows, hidden and filtered rows; a currency or unit only in the number format; two tables on one sheet; names that differ by a space or case; a title above the header when `headerRow` is not passed to bareoffice; numbers stored as text are counted though Excel's `SUM` leaves them out; a date with a time is unreadable in a date column; a column of only real dates reads under every signed format, so a format detector must look at `kind`. A merge in the header ("Sales" over A1:B1) leaves the second column with no name, so a `sum` of "Sales" adds column A only and is green; unmerge the header and name each column. A row whose only non-blank cell is `merged` is not an empty row, so `noEmptyRows` is green for it, while the same row with a plain blank cell is red `empty-rows`.
- **`written-differently` (unreleased, ruling #98).** A number or date cell reaches a text compare as it is stored (`1250`, `2026-03-04`), so `equals "1,250"` or `"04/03/2026"` would silently match nothing. It is red `written-differently` instead (and `cellsAnswer` / `formulaRows` return that kind with `bad: [{ row, column }]`), before anything is computed, after `no-result` / `merged-cell`. It applies to `equals` texts, a text `found` needle (unless some cell in range is exactly it), `lookup` `keyValue`, `containsPhrase`, and the columns of `duplicates`, `noDuplicates`, `uniqueCount` (text), `groupTotals` groups, `rows` text keys and the `where` of `diff` `newColumnRule`; not the rest of `diff`, and not the claim. A signed `decimals` or `dateFormats` entry for the column settles how a text is read. Nothing is matched by value: write the stored way, or compare as a number or date (`eq`, `dateOn`) instead of as text. **Write signed texts that way when drafting a check** (plain digits; the date as `YYYY-MM-DD`, or in the format the same check signs for that column). **A date shown as a month, a month with a year or a weekday ("June", "Jun-26", "Monday") is not recognised, so a text check for it can find nothing and a claim of nothing is green.** Write a date check as a date, not as text, with `dateFormats`: `dateOn` for ONE day, `dateBetween` for a span. A month such as June is a `dateBetween` range WITH a year, so this is not a one-for-one swap. A length of time shown as "36:00" (`[h]:mm`) is a stored number of days (`1.5`), so `equals "36:00"` is not recognised either and a `sumIf` of 0 is green. Compare the stored days (36 hours is `1.5`), not the shown text. It can be red where the text was right (`15` beside a stored 15.2; a currency-code word before a number, "TRY 5", reads as money), and it does not read unit words, a year alone, scientific notation or a date inside longer text. It may get narrower. Full rule: `docs/product/cells-prd.md` §17.9.
- **A Word file needs no code here.** Join its paragraphs with `"\n"` and use that text as a `cited` source.
- **`diff` ops `onlyColumnsChanged` and `untouchedIdentical` compare aligned keys only and do NOT notice added or deleted rows**: pair them with `rowsAdded` / `rowsDeleted`.
- **`diff`** needs a signed `keyColumn` (a blank or repeated key in either table is red `key-not-unique`; renumbering after a delete does not matter). `onlyColumnsChanged` takes a signed `columns` list (empty = nothing may change) and is red `column-changed` / `column-added` / `column-removed` (a removed column is always red); `untouchedIdentical` allows only the rows whose key is in `exceptKeys`; `rowsAdded` / `rowsDeleted` take a signed `n` (exactly n keys); `newColumnRule` applies row math to the `after` table and needs the result column to be new or changed. Cells are compared byte for byte.
- **Gaps never carry table cell text.** `items` are row numbers (`values-missing` and `rows-added-count` / `rows-deleted-count` name rows, `groups-missing` the first row of each omitted group), `row:Column` cells, column names, or a value the agent itself claimed (`values-extra`, `values-duplicated`, `keys-extra`, `groups-extra`, `groups-duplicated`, `group-total-mismatch`); the expected answer is in `full.expected` only, so a gap that reaches the worker or the audit line leaks no cell. A `duplicates` `values` claim that lists a value twice is red `values-duplicated`. `renderGaps` JSON-escapes an item that is not a plain token (letters, digits, `_ : . , -`).
- **Verdicts.** A bad or missing claim is red (`claim-missing`, `claim-malformed`, `claim-unreadable` for a throwing getter or Proxy, `claim-too-large`); a broken check or table is `stopped` (and wins over a bad claim in the same check). When a check finds a problem in the table (`unreadable-cell`, `empty-operand`, `result-empty`, `div-zero`, `no-values`, `value-overflow`, `no-band`, `lookup-not-unique`, `key-not-unique`...) AND a claim problem, the table gap is listed FIRST, so `gaps[0]` shows it. Every op has a worked example (the signed check plus, for `cells`, the full step `output`, `{ answer: <claim> }`) in `rubricVocabulary.rules.<rule>.ops.<op>.example`, run against `rubricVocabulary.cells.exampleTables` (`t` signed, `a` a diff's unsigned after table); a test runs each one green. Gaps carry `kind` (each its own name), `items` (row numbers, `row:Column` cells or keys, as strings; at most 20, `itemsTotal` when cut) and `measured` / `limit` for a count or the CLAIMED value. The expected answer is never in a gap: it is in `result.full.expected`, one `{ check, ... }` entry per such check (`value`, `rows`, `totals`, `days`, `bands`...; row lists capped at 200 with a `...Total`), for the human and the runner. `renderGaps` turns each of these gaps into a sentence, `<check id>: <what>[ (<measured> vs <limit>)][: item, item][ and N more]`, e.g. `days: claimed days are wrong: 3, 5`. `renderGaps` writes a claimed string in a cells `measured` like an item: a plain token stays bare, anything else is quoted and escaped.
- **Size caps (`rubricVocabulary.cells`).** One table may hold at most `tableMaxCells` = 500,000 cells (rows x columns) and `tableMaxChars` = 16 MiB (UTF-16 units over every cell and header); over either is red `table-too-large` (items `["cells"]` or `["chars"]`, with `measured` / `limit`), the same way `cited` treats a too-large source. A `diff` checks each of its two tables. A claim list or map over `claimMaxEntries` = 100,000 entries is red `claim-too-large`. At the cap the slowest shapes measured (a `diff` of two 500,000-cell tables with every cell changed and the header reversed: 500,000 columns x 1 row about 0.8-1.1 s, 1 column x 500,000 rows about 1 s; 10 columns x 50,000 rows about 0.2 s) and every other op, `formula` / `formulaAll` aside (they have their own work limit, and take seconds near it), under about 0.9 s (the slowest is topN on 1 column x 500,000 rows); because `gate.checkStep` runs inside the gate's ordering lock, a harness that wants less cap its tables before calling.
- Each table is copied once per `checkStep` (a later change or a hostile getter cannot change what the checks read), and a table is never mutated. `cells` / `table` / `diff` are RULES, not primitives: they are not in `primitives.json`.
- **Helpers for the caller that drafts and runs these checks (RULED #82, `docs/product/cells-prd.md` §11).** Six exports, all deterministic and at $0, none an LLM. `checkTables(spec, tables)` returns every problem a raw drafted spec has with the typed tables in one call (`no-table`, `unreadable-table`, `not-a-column`, `sha-mismatch`, `refused`; typed objects, no sentences; never throws; empty = ok). `runTableChecks(rubric, checkpoint, tables)` runs only the `table` checks of a checkpoint with no step output and returns `[{ id, verdict, gaps, fault? }]`, with the same sha lock and the same verdicts as `checkStep`. `checkSchema({ rules, columns, tables })` EMITS a JSON Schema (for a structured-output provider; it validates nothing against one) for ONE `cells` and/or `table` check (column fields an enum of the exact headers; call it once per table; one `op` enum, no `oneOf`); `claimSchema(check)` likewise emits the JSON Schema of that check's claim (strict types; `null` for a check with no claim). `groundedValues(values, text)` and `groundedLiterals(check, text)` say which number, date and time literals an AI wrote are NOT in the person's own words (one strict linear scan: `$150` does not say 15, `-5` does not say 5, `5k` says nothing, a bare `5:00` says only 05:00, only a real ISO date grounds a date). `rubricVocabulary` marks every column-bearing field with `columnAt` and lists the `where` comparisons as `cmps` / `cmpKinds`. A table sha mismatch fault now also carries `fault.inputs`: the signed names of every given table that does not hash to its sha256 (at most 20, `inputsTotal` past that). These six are primitives in `primitives.json`.

A drafting LLM reads `rubricVocabulary` (frozen; every rule with its exact fields, types, bounds and defaults) and may use only those check types (for the `cells` / `table` ops, the list to accept is `checkSchema`'s `op` enum: the vocabulary also lists the formula ops); do not hand-copy it into prompts or docs, generate from it. `maxReds` and `onExhausted` are fields of the SIGNED spec, never gate keys (a gate key of either name throws at construct). `gate.checkStep` takes no verdict and no `priorBaselines`: there is no way to hand the gate a verdict. The exported `checkStep(rubric, checkpoint, output, opts)` is the pure form for agents with no Gate; it mints nothing the gate can see.

**Deny rules on the advance** (only actions whose `type` or valid `tool` is in `advanceOn` are examined; each rule can only ADD a deny). Name the advance action with a reserved name that is no real tool's name (e.g. `fwdloop.advance`): an `advanceOn` entry equal to a real tool name (e.g. `write`) would run the rubric on the model's ordinary tool calls and could deny them:

| Rule | Meaning |
|---|---|
| `rubric.invalid` | the rubric config was swapped or its sha changed after construct; denies EVERY action |
| `rubric.unminted` | no `checkStep` has minted a verdict for this checkpoint (or the action names none) |
| `rubric.exhausted` | reds reached the signed `maxReds`; terminal until a re-sign or an ACCEPT |
| `rubric.stopped` | the instrument failed (exception, failed liveness proof, missing measurement); the runner got a `fault`, the worker got nothing |
| `rubric.red` | a check failed; the worker's retry is fed the gap only |
| `rubric.output-mismatch` | `outputSha` is not the one the verdict was minted for, or the verdict is not bound to bytes (an object with no `outputBytes`) |
| `rubric.needs-accept` | `requiresHuman` and no ACCEPT recorded for this exact `outputSha` |

A non-gating checkpoint records and returns gaps but never denies.

**Eval position and Law 9 (the floor is the ceiling).** The rubric runs AFTER the whole Axis A floor and only adds a deny. A green verdict never turns a floor deny or ask into an allow: an advance your `content.denyPatterns`, `fs`, `net`, `rwx` or `tools.allowlist` denies stays denied, and a floor ask is asked first (the rubric's own ask follows it). A rubric cannot widen a scope, raise a budget or add an allowlist entry.

**Measurements and the liveness proof.** bareguard runs no command and reads no git; you measure and pass `measurements[checkId]`. For `notWorse`, `patternAbsent` and `filesChanged` pass the tool's `exit` and `matchedPreScope` (the match count BEFORE any scope filter); `commandExit` needs `exit` only. A missing proof, or a non-zero `exit` with zero `matchedPreScope`, is `stopped` ("a crashed tool is unknown, not zero"). A tool whose "none found" is a non-zero exit declares a signed `noneExit: <n>` on the check (not on `commandExit`); an `exit` equal to it with zero matches is a live zero.

**`outputBytes` for objects.** `outputSha` is the sha256 of exactly the bytes the advance is bound to. For a string output that is its UTF-8 bytes. For an object, bareguard never serializes it, so pass `outputBytes` (a string, Buffer or Uint8Array; e.g. `JSON.stringify(artifact, null, 2)`) and keep those exact bytes for the artifact you ship; with no `outputBytes` an object gets `outputSha: null` and its advance is denied `rubric.output-mismatch`. A plain string output is the single field `text`.

**Resume: pass a stable `config.runId`.** Minted verdicts, red counts, seed baselines and ACCEPTs are rebuilt from the audit on cold start, matched by the gate's `runId` and `rubricSha`. Resume with the same `runId` AND the same audit path and a count survives; a gate with no `runId` gets a random one and starts fresh, as does a different `runId` or a re-signed spec. Nothing finds the earlier run for you.

**Accept: `"live"` or `"later"`** (signed per `requiresHuman` checkpoint, default `"live"`, nothing inferred).
- `"live"`: a green advance asks through `humanChannel` (rule `rubric.needs-accept`, event key `rubric: { rubricSha, checkpoint, outputSha, verdict, gaps }`), once per `outputSha`. Only `{ decision: "allow" }` accepts; any other reply, a timeout, a throw or no channel denies. A different `outputSha` asks again. Concurrent advances for the same `(checkpoint, outputSha)` share one ask and one `rubric_accept` line. A joiner of that shared ask gets no `approval` audit line of its own (only the owner's `aid` has one, and `rubric_accept` carries the owner's `askId`), so a reader joining approvals to decisions by `aid` sees the joiner allowed with no approval line under its own `aid`. A reply that arrives after the verdict moved on (no longer that green `outputSha`, or the checkpoint is exhausted) is discarded: no ACCEPT line, red count not reset.
- `"later"`: no live ask; the advance is denied `rubric.needs-accept` until the harness calls `gate.recordAccept`, which throws (and writes a `rubric_accept_refused` audit line) unless the checkpoint is `requiresHuman` + `"later"` and the latest verdict is GREEN for exactly that `outputSha`. `recordAccept` is **harness-only**, like `gate.add`: never give the agent a handle on the gate that can call it.

**Audit.** Phases `rubric` (one per mint), `rubric_baseline`, `rubric_accept` (`source: "live" | "later"`), `rubric_accept_refused`.

```javascript
import { Gate, createRubric, rubricSha, rubricVocabulary } from "bareguard";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

console.log(Object.keys(rubricVocabulary.rules));                                  // every rule and its exact fields

const spec = {
  schema: 1, goal: "Ship the report artifact", inputs: [],
  checkpoints: {
    build: { gating: true, checks: [
      { id: "lint-not-worse", rule: "notWorse", direction: "lower-is-better", baseline: 3, noneExit: 1 },
      { id: "has-title",      rule: "nonEmpty", field: "title" },
    ] },
    publish: { gating: true, requiresHuman: true, accept: "later", checks: [
      { id: "has-title", rule: "nonEmpty", field: "title" },
    ] },
  },
  maxReds: 3,
};
const dir = mkdtempSync(join(tmpdir(), "bg-ctx-"));
const mk = (runId) => new Gate({
  rubric: { spec, sha256: rubricSha(spec), advanceOn: ["step.done"] },
  runId, audit: { path: join(dir, "audit.jsonl") },
});
const gate = mk("job-1");
await gate.init();

// Object output: bareguard never serializes it, so bind the advance with outputBytes.
const artifact = { title: "Q3", rows: [1, 2, 3] };
const bytes = JSON.stringify(artifact, null, 2);
const meas = { "lint-not-worse": { value: 2, exit: 0, matchedPreScope: 2 } };   // the proof: exit + pre-scope count
let r = await gate.checkStep("build", artifact, { measurements: meas, outputBytes: bytes });
console.log(r.verdict, r.outputSha === (await import("node:crypto")).createHash("sha256").update(bytes).digest("hex"));

// A crashed tool (non-zero exit AND zero matches) is stopped, not green: the instrument failed.
r = await gate.checkStep("build", artifact, { measurements: { "lint-not-worse": { value: 0, exit: 2, matchedPreScope: 0 } }, outputBytes: bytes });
console.log(r.verdict, r.fault?.kind);                                            // stopped liveness
console.log((await gate.check({ type: "step.done", checkpoint: "build", outputSha: r.outputSha })).rule); // rubric.stopped

// accept: "later" - no live ask; the HARNESS records the human's answer.
r = await gate.checkStep("publish", artifact, { outputBytes: bytes });
const adv = { type: "step.done", checkpoint: "publish", outputSha: r.outputSha };
console.log((await gate.check(adv)).rule);                                         // rubric.needs-accept
await gate.recordAccept({ checkpoint: "publish", outputSha: r.outputSha, by: "hamr", askId: "ask-17" });
console.log((await gate.check(adv)).outcome);                                      // allow

// Resume: same runId + same audit path = the minted verdicts, red counts and ACCEPTs come back.
const again = mk("job-1"); await again.init();
console.log((await again.check(adv)).outcome);                                     // allow (rebuilt from the audit)
```

Spec: [`docs/product/rubric-prd.md`](docs/product/rubric-prd.md).

## Public API surface

```javascript
import {
  Gate,                           // the orchestrator
  redact,                         // standalone redaction helper
  defaultAuditPath,               // path resolver matching the env-var convention
  BudgetUnavailableError,         // thrown on lock failure / corrupt budget file
  SAFE_DEFAULT_DENY_PATTERNS,     // exposed in case you want to extend
  SAFE_DEFAULT_ASK_PATTERNS,      // exposed in case you want to extend
  routeAnnotation,                // pure Axis-B routing fn (surface × reversible × knob)
  addToGates,                     // §23.21: fan one gate.add() batch out to a fleet of gates
  createRubric, rubricSha, checkStep, renderGaps, quoteIn, numbersInQuote, rubricVocabulary, // rubric (see the Rubric section)
  runTableChecks, checkTables, checkSchema, claimSchema, groundedValues, groundedLiterals, // table helpers (cells section)
  tableText,                      // a typed-cell table as the strings the checks see (unreleased)
  globToRegex, matchAny,          // glob helpers (v0.1: `*` only)
  hostMatcher,                    // host matcher: exact host or `*.domain` (shipped in 0.38.0; not net.allowDomains semantics)
} from "bareguard";

// Ships TypeScript types (generated from JSDoc; v0.5). Config + decision/event
// shapes are fully typed — no @types package needed. Named config types are
// importable from the root or the `bareguard/types` subpath:
//   import { Gate, type GateConfig } from "bareguard";

// Gate methods (all async unless noted):
const gate = new Gate(config);
await gate.init();                                // creates audit file, reads/writes shared budget
gate.redact(action);                              // SYNC — pre-eval secrets redaction
await gate.check(action);                         // returns { outcome, severity, rule, reason }
await gate.allows(action);                        // pure boolean — no audit, no budget delta
await gate.explain(action);                       // same decision as allows(), with WHY: { allowed, outcome, rule, severity?, unset?, also? } — pure, no reason text
await gate.record(action, result);                // updates budget + emits record audit line
await gate.run(action, executor);                 // check + execute + record (one call)
await gate.annotate(fact);                         // Axis B: buffer a return-time judge fact (rides the next ask)
gate.drainAnnotations();                           // SYNC — return + clear buffered facts (agent feedback)
await gate.checkStep(checkpoint, output, opts);   // rubric: grade + mint the verdict (needs `rubric` config)
gate.drainGaps();                                 // SYNC — rubric: worker-view gaps for the retry (read-and-clear)
await gate.recordAccept({checkpoint,outputSha,by}); // rubric, HARNESS-ONLY: record an ACCEPT for an accept:"later" checkpoint
await gate.terminate(reason);                     // sticky terminate
await gate.raiseCap(dimension, newCap);           // explicit cap raise (separate from humanChannel topup)
gate.clampRwxLetters(requestedLetters);           // SYNC — rwx mode only (§23.9): attenuate a child's letters, never wider than this gate's own grant
await gate.add(entries);                          // rwx mode only (§23.21): runtime, tighten-only growth of rwx.tools
gate.rwxTools();                                  // SYNC — rwx mode only (§23.21): decoupled snapshot of the current rwx.tools map, or null
await gate.readAudit();                           // documented, read-only, decoupled: read this gate's own audit log back (see §23.21 above)
await gate.haltContext();                         // deterministic stats over audit log
```

### Primitives manifest (author-time discovery)

`primitives.json` ships alongside the package (`"./primitives.json"` exports
subpath, plus `pkg.primitives`) so an agent — or an AI assistant wiring this
in — can discover what bareguard offers and how to call it without parsing
prose:

```js
import primitives from "bareguard/primitives.json" with { type: "json" };
```

Every exported symbol whose JSDoc carries `@when` is a primitive entry
(`name`, `category`, `when`, `import`, `signature`, `fails`, `example`); 13
of 14 public exports are manifested, `BudgetUnavailableError` excluded as a
bare error class. It carries no `version` field — `package.json` is the
single authority. Nothing in `src/` reads this file; it is author-time only,
not a runtime tool surface. `npm run build:primitives` regenerates it;
`npm run check:primitives` (CI) fails the build if the committed file has
drifted from source.

The file is also browsable without installing: `unpkg.com/bareguard/primitives.json`.

## Audit log format

One JSONL file. Default path: `$XDG_STATE_HOME/bareguard/<root-run-id>.jsonl`. Override via `audit.path` in config or `BAREGUARD_AUDIT_PATH` env var.

**Phases:**

| `phase` | When | Key extra fields |
|---|---|---|
| `gate` | every `gate.check()` decision | `action`, `decision`, `severity`, `rule`, `reason` |
| `record` | every `gate.record()` | `action`, `result` (incl. `costUsd`, `tokens`) |
| `approval` | humanChannel returned a decision | `decision`, `reason`, `newCap` |
| `halt` | dedicated grep target on halt | `dimension` (`costUsd`/`tokens`/`turns`), `spent`, `cap`, `rule`, `awaiting` |
| `topup` | runner / humanChannel raised a cap | `dimension`, `oldCap`, `newCap` |
| `terminate` | gate terminated (graceful) | `reason` |
| `annotate` | every well-formed `gate.annotate()` fact | `surface`, `verdict`, `where`, `meta` |
| `annotate_dropped` | the annotation buffer (256 facts) evicted one: on the first eviction, then once per 256 more. Nothing else changes | `dropped` (cumulative for the gate's life; a drain does not reset it) |
| `annotate_malformed` | a `gate.annotate()` fact that could not be read (see Axis B below). Nothing buffered; no decision changed | `reason` (`not-an-object` \| `array` \| `missing-surface` \| `unreadable`) |

Every line carries: `ts`, `seq`, `run_id`, `parent_run_id`, `spawn_depth`. Use `parent_run_id` to reconstruct the family tree.

```bash
# What stopped the run last night?
grep '"phase":"halt"' run.jsonl | jq

# Spend total
jq 'select(.phase=="record") | .result.costUsd' run.jsonl | paste -sd+ | bc

# Just child runs
jq 'select(.spawn_depth >= 1)' run.jsonl
```

## Key contracts

- **Serial calls per Gate instance.** `gate.check` and `gate.record` MUST be called serially per `Gate`. Concurrent calls produce undefined `seq` ordering. Multiple Gate instances (parent + child processes) MAY run concurrently — they're independent.
- **Caller redacts results.** bareguard auto-redacts actions if `secrets` config is provided; results are the caller's responsibility before `gate.record`.
- **`humanChannel` returns a structured decision.** `{ decision: "allow" | "deny" | "topup" | "terminate", newCap?, reason? }`. Never `undefined`. Throwing or returning unknown decisions is treated as deny.
- **No `gate.checkBatch` in v0.1.** If a runner needs concurrent action evaluation, that's v0.2.
- **bareguard never invokes I/O on its own.** It calls a function YOU registered (`humanChannel`, `executor` in `gate.run`). All TUIs, prompts, and PINs are runner-side.

## Patterns, not features

These are deliberately NOT in bareguard. Don't look for them — build them or use a different layer.

| Pattern | Not built in because | How to do it |
|---|---|---|
| **Content guardrails** (toxicity, PII, schema) | Different layer — model output, not action | `guardrails-ai` for content; bareguard for actions. They compose. |
| **Sandboxing** (containment of effects) | Different layer — bareguard prevents calls; sandbox contains effects | Docker / gVisor / Firecracker. Wrap your executor in a sandbox call. |
| **Identity / authn / authz** | bareguard sees actions, not principals | Pass a different `Gate` instance per user. |
| **PIN / second-factor for approvals** | Authentication is the runner's UX | Implement in `humanChannel`: prompt for PIN before returning `decision`. |
| **Rate limits against external APIs** | The API's job, or a separate rate-limit lib | Wrap the executor; bareguard doesn't know about external services. |
| **Scheduler / daemon** | bareguard is a library, not a service | bareagent's `defer` tool + cron + a `wake.sh` script. |
| **Telemetry / SaaS / dashboards** | Bare-suite philosophy | JSONL is grep-able. Pipe it to whatever you want — Datadog, Loki, S3 are caller's adapters. |
| **Per-tool ask-patterns** | Use `tools.denyArgPatterns` for tool-specific rules; ask is universal | If you really need a per-tool ask, narrow `content.askPatterns` to match the tool name + the dangerous arg. |

## Gotchas

1. **Allowlist does NOT silence asks.** Allowlisting `bash` does not bypass `content.askPatterns: [/\bdelete\b/i]`. A `delete` in the bash command still triggers humanChannel. This is intentional (v0.5 §4) — the v0.4 short-circuit was a foot-gun that silently disabled safe defaults. To silence, narrow `content.askPatterns`.
2. **Budget caps are SOFT.** Cross-process budget can be exceeded by one action's spend before next refresh. Halt fires reliably on the next check after a record. Don't rely on hard cents-precision enforcement.
3. **Audit line size capped at 3.5KB.** POSIX `O_APPEND` atomicity requires < PIPE_BUF (4KB). Larger `action.args` are auto-truncated with `[TRUNCATED:...]` markers. Don't put 10MB blobs in your action. If the whole line can't be serialized at all (a cyclic `action`/`result`, a `BigInt`, a throwing `toJSON`/getter), the emitted line degrades to a scalars-only line tagged `_dropped: "payload not serializable"` (plus `_dropped_carriers: true` if even re-deriving `result`/`action.type` for budget accounting failed) rather than losing the line or crashing the gate.
4. **Glob is `*`-only in v0.1.** No `?`, no `[abc]`, no escapes. `mcp:*/admin_*` matches anything in the middle, including `/`. v0.2 may add `**`.
5. **Secrets redaction is default-on but narrow.** Key-aware redaction (BG-1) fires with no config for `apiKey`/`api_key`/`authorization` + `Bearer …`/`sk-…` values — but NOT for `*_token`/`*_secret`-named keys (false-positive risk on `page_token`); add those via `secrets.keys`. **Env-var** redaction additionally needs values ≥ 8 chars (a short env var like `PORT=5432` isn't redacted — likely not a secret and would over-match). Disable the whole default-on backstop with `secrets.redactKeys: false`.
6. **`gate.allows()` is a catalog pre-filter, NOT an authorization gate.** It returns `true` for askHuman actions (so ask-gated tools still show in a catalog and the human is prompted at invoke time) — it returns `false` for outright `deny`/halt and for the three unset asks (`tools.allowlist.unset`, `bash.allow.unset`, `net.allowDomains.unset`; see "`gate.allows()` and the three unset asks" above), so an empty menu means an unset opener: `gate.explain(action)` names the rule. **Always call `gate.check()` before executing**; never use `allows()` as the security decision.
7. **`gate.run(action, executor)` returns the executor's result on allow, OR `{ error: { type: "policy_denied", rule, reason, action_summary } }` on deny.** Doesn't throw. Halt severity inside `run` returns the same error shape with `severity: "halt"`.
8. **Topup loop max 5 iterations.** If humanChannel returns topup but the new cap still halts, bareguard re-calls humanChannel up to 5 times before forcing a deny+halt with reason `"topup loop exceeded 5 iterations"`. Defensive guard against runaway humans.
9. **Children inherit the audit file via env, not config.** Set `BAREGUARD_AUDIT_PATH` (and `BAREGUARD_BUDGET_FILE`, `BAREGUARD_PARENT_RUN_ID`, `BAREGUARD_SPAWN_DEPTH`) when spawning. The child's `new Gate({})` picks them up automatically.
10. **`gate.terminate()` is sticky.** Once called, every subsequent `gate.check` returns deny+halt with `rule: "gate.terminated"`. Your runner's loop should exit cleanly on this rule.
11. **Windows uses a lock fallback for audit.** `process.platform === "win32"` triggers `proper-lockfile` around audit appends. Slower than the POSIX `O_APPEND` fast path, and it has a concurrency limit: each emit retries the lock for about 1.5 s (10 retries, 20-200 ms apart), so with more than about 10 emitters in flight at once against one audit file, some `check()`/`record()`/`annotate()` calls throw "Lock file is already being held". Seen on Linux with the same lock options, not reproduced on a real Windows harness. On Windows, bound how many emits run at once per audit file, or give each high-concurrency gate its own audit file. POSIX takes no lock and is not affected.
12. **`limits.maxTurns` counts every `gate.record` call, not "LLM rounds".** One LLM record + one tool record per round means 1 round = 2 turns. For a "tool-calling-rounds" budget use **`limits.maxToolRounds: N`** (v0.4.2) — sibling halt counter that ticks only on records where `action.type !== "llm"`. Name your LLM records `type: "llm"` to opt in.
13. **bash / fs / net primitives accept either flat or nested action shape** (v0.4.1). `{type: "bash", cmd}` and `{type: "bash", args: {cmd | command}}` both work; same for fs (`path`) and net (`url`). Flat wins when both are set. Makes wireGate-style `{type, args, _ctx}` adapters compose without a translation layer.
14. **`fs` is deny-by-default and symlink-resolved (0.19.0, BREAKING — see CHANGELOG).** `fs.readScope`/`fs.writeScope` are unset-or-`[]` = deny everything for that action kind; there is no more "unconfigured = no opinion" for `read`/`write`/`edit`. A folder listed only in `writeScope` is not readable (no crossover either direction) — list it in both to grant both. `fs.deny` is an optional extra layer *inside* whatever the scopes already allow; a malformed `fs.deny`/`readScope`/`writeScope` (bad shape or element) denies via the matching released `fs.<key>.invalid` rule. Entries accept absolute paths or `~`/`~/x` (expanded once via `os.homedir()` at construct); `~user`, relative, empty, and non-string entries throw at construct. Agent-supplied paths are NEVER canonicalized by the gate — missing (`action.path`/`action.args.path` both absent or `null`), non-string, empty, `~`-prefixed, or relative all deny outright via one rule, `fs.invalidPath` (the reason string says which); canonicalize before you pass a path in if your caller might send one relative to a cwd. Symlink/resolved-path checking is ON by default with **no opt-out**: `.`/`..` segments are collapsed AND every symlink on the walk (the checked path, and every scope/deny root, resolved fresh on every call) is followed via `realpath` — root-aware on Windows (a drive letter or UNC share terminates the walk, not just `/`) — a symlink *inside* an allowed scope that points outside it now denies (`<scope>.symlinkEscape`), a dangling symlink anywhere on the walk denies (`<scope>.danglingSymlink`), and a genuine symlink cycle denies (`<scope>.resolveError`, ELOOP). A brand-new file/dir that doesn't exist yet still checks cleanly (nearest-existing-ancestor + tail). Costs ~100–150µs/check for an existing target with one shallow (depth ~4) scope root, ~300–360µs at root depth ~13, ~550–650µs with 20 roots (measured, machine-dependent, N=5000, single-threaded Linux dev box; pre-0.19.2 it was ~75–150 / ~230–300 / ~75–100µs). Cost grows with scope roots × path depth: every check lstat-walks every component of every root in the relevant scope, uncached by design so a swap is caught. (Pre-0.19's lexical-only check was ~1–2µs; the ~75–80µs not-yet-created figure predates 0.19.2 and is unre-measured.) **Scope roots must not be symlinks (0.19.2, BREAKING security fix):** a `readScope`/`writeScope` entry that is a symlink, is dangling, or has a symlink in ANY path component throws at `Gate` construction (list the real resolved path — the error names it); every check re-verifies all roots of the relevant scope and denies `<scope>.symlinkRoot` (`fs.readScope.symlinkRoot` / `fs.writeScope.symlinkRoot`) if one has since become a symlink, including on a direct `fsCheck()` call. The re-verification is check-time only: a root swapped between an allowed `check()` and the harness's actual write is not caught — closing that window (e.g. `openat`/`O_NOFOLLOW`, or writing in a dir the agent can't modify) is the harness's job. Previously a symlinked root was realpath'd, silently moving the scope to the link's target. A scope entry that doesn't exist yet (no symlink above it) is unchanged. `fs.deny` roots are exempt (a moved deny root only narrows). **macOS:** `os.tmpdir()` (`/var`->`/private/var`), `/tmp` and `/etc` are symlinks — use `fs.realpathSync(...)` for scope roots.
15. **`net.denyPrivateIps` is hostname-based, not post-DNS.** It blocks `localhost`, `*.localhost` (one trailing dot tolerated), IPv4 private/loopback/link-local (incl. cloud-metadata `169.254.169.254` and `0.0.0.0`), IPv6 loopback/ULA/link-local (brackets stripped), and IPv4-mapped IPv6. It does NOT resolve DNS, so a public hostname that resolves to a private address (DNS rebinding) is not caught — resolve-then-check upstream if that's in your threat model. Pair with `net.allowDomains` for a positive egress allowlist. **`net` gates on URL PRESENCE, not on `action.type` (fixed 0.18.0; a security fix — see CHANGELOG).** `netCheck` runs on any action carrying `action.url` or `action.args.url` (present, not null/undefined), whatever the action's `type` string is — it is NOT limited to `type === "fetch"`. Through 0.17.0 it was gated on the literal string `action.type === "fetch"`, so rwx web-call shapes like `fetch.get`/`fetch.post` (§23.13 #3), `<vendor>.<operationId>` (§23.12), and a runtime spec-less `<host>.<METHOD> <path>` key (§23.21) all skipped `net` entirely — an allowDomains/denyPrivateIps bypass. **Harness contract:** put the URL you will actually fetch in `url` (or `args.url`); a URL carried in any other field is not checked. A `{type:"fetch"}` with no url anywhere is still a no-op.
16. **`bash.allow` fails closed on shell metacharacters** (v0.4.5). When `bash.allow` is set, any command containing `;`, `|`, `&`, `$`, `` ` ``, `(`, `)`, `<`, `>`, or a newline is **denied** (rule `bash.allow.shellMeta`) — a prefix allowlist can't bound what runs after a chain/pipe/substitution. This also denies legitimate pipes like `git log | head`. If you need chaining, don't rely on `bash.allow` as the boundary — use `content.denyPatterns` (which scans the whole command) or `bash.denyPatterns`. **A `bash.allow` prefix now matches only on a word boundary** (fixed in 0.19.1, gap predated 0.19.0): `allow: ["git status"]` matches `"git status"` and `"git status -s"` (next char is a space or tab) but not `"git statuses-are-fine"` or `"git statusx"` — previously a plain `cmd.startsWith(prefix)` admitted any command sharing the same leading bytes. The boundary is ASCII space/tab only, not any Unicode whitespace: `allow: ["ls"]` must not admit `"ls /etc"` (NBSP) — the shell only splits words on space/tab, and newline/CR are already denied upstream by the shellMeta check. A prefix already authored with a trailing space (e.g. `"git "`) carries its own boundary and is unaffected. **An empty-string or whitespace-only `bash.allow` element is invalid config (0.19.1, BREAKING)**, not a wildcard: `allow: [""]` used to allow every command (`"".startsWith` is always true) — it now throws at `Gate` construction, or denies `bash.allow.invalid` at runtime for a direct `bashCheck()` call / a post-construction `cfg` swap. Scoped to `bash.allow` only; other string-array keys (`tools.allowlist`, `net.allowDomains`, etc.) still accept `""`, since it's inert for each of them.
17. **Audit auto-redacts on every line — DEFAULT-ON (BG-1)**, not just when `secrets` is configured. Key-aware redaction (`apiKey`/`api_key`/`authorization` + `Bearer …`/`sk-…`) runs with zero config; `secrets.envVars`/`patterns`/`keys` layer on top; `secrets.redactKeys: false` disables the default-on backstop. The gate redacts `action`, `result`, `reason`, `where`, and `meta` at write time. Eval runs on the *unredacted* action (matching is never weakened) and the redactor is non-mutating (the caller's object is untouched); only the persisted log is masked. Don't pre-redact before `check()`/`record()` — it's redundant and would weaken policy matching.
18. **rwx's `spawn` gets no automatic letter.** §23.9 rejects tagging every `spawn` call `x` by default (it would make every agent with helpers read as dangerous), but that does NOT exempt `spawn` from deny-by-absence — an untagged `spawn` in rwx mode denies `rwx.unlisted` like any other tool. Add it to `rwx.tools` explicitly.
19. **`fetch.get`/`fetch.post` in rwx mode is a caller convention, not a bareguard feature.** rwx matches `action.type` literally; a bare `{type:"fetch"}` is NOT covered by `"fetch.get"`/`"fetch.post"` entries — your action-emitting code must set the split type itself (§23.13 decision 3). Whatever type you use, put the URL in `url`/`args.url` so `net` (item 15) actually gates it.
20. **`action.tool` is an optional identity field, separate from `action.type` (0.19.0, agreed with bare-agent).** `type` stays the action KIND — fs/bash/net/spawn/defer kind checks never look at `tool`. `tool`, when present, becomes the identity for ALLOW-side lookups: `tools.allowlist`, the rwx tools-map row, and the key `tools.denyArgPatterns` is looked up under all use `action.tool ?? action.type`. DENY-side checks (`tools.denylist`, `denyArgPatterns`) match if EITHER `type` OR `tool` hits — adding `tool` can only widen deny surface, never loosen it. A present-but-invalid `tool` (not a non-empty string, e.g. a number or `""`) denies fail-closed via `tools.invalidTool` — one rule name whether `tools` or `rwx` is the primitive evaluating it, since `action.tool` is one shared field; `tool: null` is treated the same as absent. An action with no `tool` field behaves byte-identical to pre-0.19.0.
21. **`bash.classify` patterns are ReDoS-safe (linear-time)**. The shipped severity corpus avoids catastrophic backtracking — a crafted command string (e.g. `rm -rfrfrf…`) classifies in linear time (1 MB ≈ 16 ms), so a hostile/confused agent can't hang the gate via the classifier. If you add your own `extraDestructive` / `extraSuperDestructive` patterns, keep them linear too: avoid multiple consecutive unbounded quantifiers over the same class (`[a-z]*x[a-z]*y[a-z]*`); prefer non-consuming lookaheads. **Defense-in-depth:** classify runs at the ask step (4), after the deny floor (steps 1–3) — it can only escalate to a human ask, never downgrade a deny. It is best-effort UX tiering, **not** a sandbox.
22. **A tool that walks a directory must check every path it touches.** The gate sees only the action you hand it: a grep/glob/find gated as one `{type:"read", path:<root>}` passes when `<root>` is in `fs.readScope`, and the tool then reads every file under it, including paths under `fs.deny` or outside a scope via a nested symlink. Those reads are never checked, and closing that check-to-use gap is the harness's job. Any tool that expands one checked action into many reads/writes should call `await gate.allows({ type: "read", tool: <same tool id>, path: <absolute path> })` per directory BEFORE descending (false: prune the subtree) and per file BEFORE reading (false: skip it). `allows()` is a pure query (no audit line, no budget delta, no humanChannel call) that runs the full rule chain, so `readScope`, `fs.deny`, symlink resolution and `fs.invalidPath` all apply per path (paths must be absolute; the gate never canonicalizes). Limit: `allows()` returns true for anything that is not a deny, so an action that would ASK counts as allowed. `fs` rules never ask, but a `content`/`flags` ask would not be enforced by this pattern. Cost: each call does the realpath/lstat walk described in #14, so total cost grows with the number of paths checked times scope roots times depth; pruning at directories keeps it bounded.

## Recipes

Each recipe shows the keys it is about. Under the closed defaults a gate that leaves `tools.allowlist`, `bash.allow` or `net.allowDomains` unset asks on the matching actions (a deny with no `humanChannel`), so add the openers from [Closed defaults](#closed-defaults-unset-asks--opens-ruling-86) for the areas the agent really uses.

### Recipe 1: Wrap an existing executor with `gate.run`

```javascript
const result = await gate.run(action, async (action) => {
  return await yourExecutor(action);
});
// result is either the executor's return OR { error: { type: "policy_denied", ... } } on deny.
```

### Recipe 2: Catalog pre-filter via `gate.allows`

```javascript
import { Gate } from "bareguard";

const gate = new Gate({
  tools: { allowlist: ["bash", "fetch", "mcp:linear.app/*"] },
});
await gate.init();

const catalog = await mcpServer.listTools();   // your code
const visible = [];
for (const t of catalog) {
  if (await gate.allows({ type: t.name, args: t.exampleArgs })) {
    visible.push(t);
  }
}
// `visible` excludes tools that would be denied. Tools that would ASK
// the human at invoke time STAY visible — the human is in the loop later.
```

### Recipe 3: Multi-process spawn with shared budget

```javascript
// parent.js
import { Gate } from "bareguard";
import { spawn } from "node:child_process";

const gate = new Gate({
  budget: { maxCostUsd: 5.00, sharedFile: "/run/agent/budget.json" },
  limits: { maxChildren: 4, maxDepth: 3 },
  humanChannel: async (event) => { /* loud prompt */ },
});
await gate.init();

const decision = await gate.check({ type: "spawn", config: "child" });
if (decision.outcome === "allow") {
  const child = spawn("node", ["child.js"], {
    env: {
      ...process.env,
      BAREGUARD_BUDGET_FILE: gate.budget.sharedFile,
      BAREGUARD_AUDIT_PATH:  gate.audit.filePath,
      BAREGUARD_PARENT_RUN_ID: gate.runId,
      BAREGUARD_SPAWN_DEPTH:  String(gate.spawnDepth + 1),
    },
  });
  await gate.record({ type: "spawn", config: "child" }, { child_run_id: child.pid, costUsd: 0 });
}
```

### Recipe 4: humanChannel via terminal readline

```javascript
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = (q) => new Promise(r => rl.question(q, r));

const gate = new Gate({
  humanChannel: async (event) => {
    if (event.kind === "halt") {
      console.log(`\n[HALT] ${event.rule}: ${event.reason}`);
      console.log(`Spent: $${event.context.spent.costUsd.toFixed(4)} of $${event.context.cap.costUsd}`);
      console.log(`Last 5 ticks: ${event.context.spendRate.last5.map(x => x.toFixed(4)).join(", ")}`);
      const choice = await ask("(a)llow more — by how much? (t)erminate / (d)eny: ");
      if (choice.startsWith("t")) return { decision: "terminate", reason: "operator stopped" };
      if (choice.startsWith("d")) return { decision: "deny" };
      const amt = parseFloat(await ask("New cap (USD): "));
      return { decision: "topup", newCap: amt, reason: "operator approved topup" };
    }
    // event.kind === "ask"
    console.log(`\n[ASK] ${event.rule}: ${event.reason}`);
    console.log(`Action: ${JSON.stringify(event.action).slice(0, 200)}`);
    const ok = (await ask("Allow? (y/N): ")).toLowerCase().startsWith("y");
    return { decision: ok ? "allow" : "deny" };
  },
});
```

### Recipe 5: humanChannel via Slack reaction

```javascript
const gate = new Gate({
  humanChannel: async (event) => {
    const msg = await slack.chat.postMessage({
      channel: "#approvals",
      text: `*${event.kind.toUpperCase()}*: ${event.rule}\nReason: ${event.reason}\n\`\`\`${JSON.stringify(event.action || event.context, null, 2).slice(0, 1500)}\`\`\``,
    });
    await slack.reactions.add({ channel: msg.channel, timestamp: msg.ts, name: "white_check_mark" });
    await slack.reactions.add({ channel: msg.channel, timestamp: msg.ts, name: "x" });
    // poll for which reaction the operator added (or wait for events API)
    const choice = await waitForReaction(msg, ["white_check_mark", "x"], 300_000);
    if (!choice)                       return { decision: "deny", reason: "approval timed out" };
    if (choice === "x")                return { decision: "deny" };
    if (event.kind === "halt")         return { decision: "topup", newCap: event.context.cap.costUsd * 2 };
    return { decision: "allow" };
  },
});
```

### Recipe 6: humanChannel with PIN verification

```javascript
const gate = new Gate({
  humanChannel: async (event) => {
    const pin = await promptPin();
    if (!verifyPin(pin)) return { decision: "deny", reason: "PIN mismatch" };
    if (event.kind === "halt") return { decision: "topup", newCap: event.context.cap.costUsd + 5 };
    return { decision: "allow" };
  },
});
// PIN is bareguard's NO-GO list — authentication is YOUR layer. The recipe
// shows how to wire a PIN-checking runner; bareguard never sees the PIN.
```

### Recipe 7: Per-tool denyArgPatterns for an MCP tool

```javascript
const gate = new Gate({
  tools: {
    allowlist: ["mcp:linear.app/*"],
    denyArgPatterns: {
      "mcp:linear.app/update_issue": [/priority.*critical/i],
      "mcp:linear.app/delete_comment": [/.*/],   // never allow this one
    },
  },
});
// Even though Linear is allowlisted broadly, specific dangerous shapes are denied.
```

### Recipe 8: bareguard + bareagent + beeperbox (50+ messengers)

```javascript
import { Gate } from "bareguard";
import { Loop, createMCPBridge } from "bare-agent";

const gate = new Gate({
  tools: {
    allowlist: ["mcp:beeperbox/*"],
    denylist:  ["mcp:beeperbox/delete_*"],         // belt and suspenders
    denyArgPatterns: {
      "mcp:beeperbox/send_message": [/"chat_id":\s*"finance"/],   // no automated messages to finance team
    },
  },
  budget:  { maxCostUsd: 1.00 },                    // small cap — manual approve to extend
  humanChannel: yourSlackOrPinChannel,
});
await gate.init();

const bridge = await createMCPBridge();             // bareagent discovers beeperbox MCP server
const loop = new Loop({
  provider: yourProvider,
  policy:   async (toolName, args) => {
    // bareagent's policy hook → forward to bareguard.gate.check
    const decision = await gate.check({ type: toolName, args });
    return decision.outcome === "allow";
  },
  audit: gate.audit.filePath,                       // share the same JSONL file
});
const result = await loop.run([{ role: "user", content: "Tell mom I'm running late" }], bridge.tools);
```

beeperbox provides `send_message`, `list_chats`, `get_messages`, `mark_as_read` etc. across WhatsApp / iMessage / Signal / Telegram / Slack / Discord / RCS / SMS / and many more — one Docker container, one MCP server, all under one bareguard policy.

### Recipe 9: spawn / defer rate caps

Cap how many `defer` and `spawn` actions can pass through the gate per minute. Counted from the audit log (no separate counter file), per-family (across the spawn tree rooted at the topmost `run_id`).

```javascript
const gate = new Gate({
  defer: { ratePerMinute: 30 },         // default: 15
  spawn: { ratePerMinute: 5 },          // default: 10
  limits: { maxChildren: 8, maxDepth: 3 }, // concurrency caps still apply
  // ...
});

// Eval order is unchanged — defer-rate / spawn-rate sit at step 3 alongside
// bash, fs, net, limits.maxChildren, tools.denyArgPatterns. First match wins.
const dec = await gate.check({ type: "defer", args: { action, when: "1h" } });
// dec.outcome === "deny", dec.rule === "defer.ratePerMinute" if exceeded
```

**Defense in depth on `defer`.** A defer is two distinct `gate.check` calls: the `defer` action at emit (counts toward `defer.ratePerMinute`) and the inner action at fire (counts toward whatever rules apply to its own type). The audit log records both decisions.

**Per-family scope is automatic.** The audit file is keyed by `root_run_id`, and spawned children inherit it via `BAREGUARD_AUDIT_PATH`. Counting that one file = the family's rate. Cross-family runs use different audit files, so they don't see each other's counts.

**See bareagent v0.9.0 for the consumer side.** The `defer` and `spawn` tools that exercise these caps shipped in [bare-agent@0.9.0](https://www.npmjs.com/package/bare-agent), with [`examples/wake.sh`](https://github.com/hamr0/bareagent/blob/main/examples/wake.sh) as the wake-script reference and [`examples/orchestrator/`](https://github.com/hamr0/bareagent/tree/main/examples/orchestrator) showing parent + child agents sharing one rate cap via inherited audit path.

### Recipe 10: Sticky approvals — humanChannel wrapper

bareguard never caches `humanChannel` returns — every ask reaches it fresh. If your UX wants "ask once, remember the answer" semantics, wrap the channel with a TTL'd decision cache:

```javascript
import { stickyApprovals } from "./your-wrapper.js";   // ~25 LOC — see README Recipe 8 for the body

const gate = new Gate({
  humanChannel: stickyApprovals(myActualHumanChannel, { ttlMs: 30 * 60 * 1000 }),
});
```

The wrapper caches `allow` returns (deny / halt / topup / terminate always bypass) keyed by the action shape minus `_ctx`, and tags the cached return's `reason` so `phase: "approval"` audit lines still show every cached and fresh decision. **Why this is a recipe and not a primitive:** "same action" has no universal definition — same args? same arg shape? same session? what TTL? — and the gate would have to pick one. PRD §17 records this as a NO-GO. Full body in [README Recipe 8](README.md#8-sticky-approvals--humanchannel-wrapper).

### Recipe 11: Axis B — surface a return-time judge fact on the next approval

The primitives gate the **action**; `gate.annotate` carries a fact about the **result** — did it honor the user's request? The fact is the caller's (a deterministic check, or a caller-side LLM judge returning a decisive `honored`/`broke`); bareguard never runs an LLM and checks only deterministic facts against declared, enumerated rules (for checks bareguard itself grades, see the Rubric section). bareguard buffers it, audits it, and lets it ride the next human ask so the approver sees independent facts, not the agent's spin. It never blocks alone.

```javascript
const gate = new Gate({
  flags: { needsReview: { yes: "ask" } },
  // operator declares which action TYPES are undoable — read off the gated action,
  // never the fact / agent / model (a hallucinated "reversible" must not auto-pass):
  axisB: { reversibleEscalation: "strict", reversible: ["recall", "search"] },
  humanChannel: async (event) => {
    if (event.annotations) for (const a of event.annotations) console.log("⚠", a.where);
    return { decision: "allow" };
  },
});
await gate.init();

// your caller-side judge over (verbatim request, returned value) → honored | broke:
const verdict = await myJudge(userRequest, toolResult);          // "honored" | "broke"
await gate.annotate({ surface: verdict !== "honored", verdict, where: "you said under €300; the booking is €400" });

await gate.check({ type: "book", needsReview: "yes" });          // the buffered fact rides this ask
const facts = gate.drainAnnotations();                            // and/or feed back to the agent each turn
```

**`surface` MUST be an explicit boolean.** It is the only load-bearing field, so it is
what the contract is checked on. A fact without one is not normalized, it is REJECTED —
nothing buffered, nothing drained, and an `annotate_malformed` audit row with the reason:

```js
gate.annotate([fact]);                       // reason "array"        — pass ONE object, never an array
gate.annotate({ kind, field, stated, text }); // reason "missing-surface" — retired pre-E6 sketch shape
gate.annotate({ verdict, where });            // reason "missing-surface" — `surface` forgotten
gate.annotate(null);                          // reason "not-an-object"
gate.annotate(hostileGetterObject);           // reason "unreadable"   — the read itself threw
```

**Bounds (ruling #71).** The buffer holds at most **256** facts (internal, not exported). A push past it evicts the oldest `surface:false` fact, else the oldest overall, so a flood of honored facts cannot displace a `broke` one; every fact still gets its `annotate` audit line, and an `annotate_dropped` row (`dropped`, cumulative) is written on the first eviction and then once per 256 more. `meta` is capped at 1000 bytes **partially**: over the cap whole top-level keys are dropped, largest serialized first (ties by name), strings never cut, leaving the surviving keys plus `_truncated: true`, `bytes` (original size) and `_droppedKeys` (names; `_droppedKeysMore` counts any left off). `{ id, rid, agent, url: <5 KB> }` keeps `id`, `rid`, `agent`. The same rule runs again on the audit line after redaction, so those keys also stay on disk. A caller key named `_truncated`/`bytes`/`_droppedKeys`/`_droppedKeysMore` is removed when the bound fires (the markers win); an array `meta` or one where nothing fits becomes `{_truncated, bytes}`.

Rejection changes no decision and never throws because of the fact you passed (an audit
*write* failure — full disk, unwritable path — still propagates, like every other phase).
Without this rule all of the above normalized into a fact **byte-identical to a legitimate
`honored` one**, so an unreadable call and a clean result looked the same and routed as `pass`.

Routing is `routeAnnotation(surface, reversible, knob)` (pure, exported): a `broke` fact on an irreversible action — or on a reversible one under `strict` — rides the ask; under `relaxed` a reversible `broke` goes to audit + agent-feedback only. The knob is pure noise control, never safety. **Why the judge is caller-side:** bareguard putting an LLM inside the floor would drop a fallible model into the decision path; keep the model out — bareguard only buffers, routes, and sinks the fact you computed.

## See also

- [`docs/product/bareguard-prd.md`](docs/product/bareguard-prd.md) — unified PRD.
- [`docs/product/harness-cookbook.md`](docs/product/harness-cookbook.md) — operator-vetted capability bundles: tighten-only presets over one floor.
- [`docs/product/non-roadmap.md`](docs/product/non-roadmap.md) — the NO-GO list.
- [`docs/product/decisions-log.md`](docs/product/decisions-log.md) — decisions resolved across versions.
- [`CHANGELOG.md`](CHANGELOG.md) — release-by-release diff.
- [bareagent](https://github.com/hamr0/bareagent) — the loop runner that imports bareguard.
- [beeperbox](https://github.com/hamr0/beeperbox) — 50+ messenger reach via MCP.
