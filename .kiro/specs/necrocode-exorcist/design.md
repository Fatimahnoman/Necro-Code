# Design Document — NecroCode Exorcist

> Audited against the implementation. File paths are relative to the repository root.
> Where the previous docs and the code disagreed, the code won (see "Audit corrections").

## Overview

NecroCode is a Next.js 15 App Router application. The browser holds all UI state.
Four route handlers do the server work:

| Route | File | Purpose |
| --- | --- | --- |
| `GET`/`POST /api/agent/stream` | `app/api/agent/stream/route.ts` | Hybrid exorcism, narrated as SSE |
| `GET`/`POST /api/exorcise` | `app/api/exorcise/route.ts` | Same engine, plain JSON response (judge and CLI tool) |
| `POST /api/run` | `app/api/run/route.ts` | Cloud and host sandbox for non-browser runtimes |
| `POST /api/github` | `app/api/github/route.ts` | GitHub repo/file summoning |

All routes set `dynamic = "force-dynamic"` and `runtime = "nodejs"`. The stream, exorcise and run routes set `maxDuration = 60`.

## Architecture

```
┌────────────────────────── Browser (app/page.tsx, "use client") ──────────────────────────┐
│ ControlPanel ──code,lang,directive──▶ useAgentStream ──POST──▶ /api/agent/stream (SSE)   │
│  │  └─ GitHub form ──POST {url}──────────────────────────────▶ /api/github              │
│  │                                                                                        │
│ AgentCanvas ◀── nodes, aura, progress ◀── AgentStreamState ◀── AgentEvent frames          │
│  └ ExecutionGraph3D (R3F) | RitualGraph2D       HorrorBackdrop · BatSwarmOverlay          │
│ Terminal ◀── logs, summary, finalCode ── tabs: Logs | Diff | Sandbox                      │
│  ├ diffLines/diffStats (lib/diff.ts)                                                      │
│  ├ ExportMenu → buildAutopsyReport / buildUnifiedPatch (lib/report.ts)                    │
│  └ useCodeSandbox.run() ──┬─ JS/TS/TSX → Blob Worker (sucrase)                            │
│                           ├─ Python    → Pyodide Worker ──fallback──▶ /api/run            │
│                           ├─ SQL       → lib/localSql.ts (in browser)                     │
│                           └─ others    → /api/run                                         │
│ HistoryDrawer ⇄ useGrimoireHistory (localStorage)   ApiSigilsModal ⇄ useApiSigils         │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### Stack

Next.js 15, React 19, TypeScript (`strict`), Tailwind CSS 3, Framer Motion 11,
three 0.187, `@react-three/fiber` 9, `@react-three/drei` 10, lucide-react, sucrase
(TS transpile in the browser and in `/api/run`). No test runner and no database.

## Data-flow pipelines

### Pipeline A — Exorcism (`/api/agent/stream`)

```
request {code, directive, language} + x-necro-*-key headers
  │ normalize: empty → DEFAULT_CURSED_CODE; >400000 chars → truncate + warn;
  │            directive ≤500; unknown language → "javascript"
  ▼
baseReport = exorciseArtifact(code, language)          ← always runs (lib/exorcist.ts)
  ▼
hasLiveSigils? ──no──▶ cleaned = baseReport, engine = DEFAULT_ENGINE ("Heuristic")
  │yes
  ▼
tryLiveExorcism (Gemini → Groq → OpenRouter, 8 s each)  ← usableCode + validateFullRewrite
  │ null ───────────────────────────────────────────────▶ cleaned = baseReport
  ▼
cleaned = exorciseArtifact(live.code, language)        ← built-in engine re-verifies the model
  ▼
appliedFixes = dedupe(base ∪ cleaned by id:line)
summary.fixed = fixes whose id:line ∉ cleaned.remaining
healthBefore = healthScore(base.findings); healthAfter = healthScore(remaining)
  ▼
buildScript → timed steps → SSE frames "event: agent" → controller.close()
```

### Pipeline B — Sandbox run (`hooks/useCodeSandbox.ts`, `app/api/run/route.ts`)

```
Terminal "Test Sandbox" / "Gen Test"
  → checkRuntimeMatch(code, language)    mismatch ⇒ reject(lines), nothing runs
  → run(code, language, purpose)         stop() any previous run first
```

### Pipeline C — Summon (`ControlPanel` → `/api/github`)

```
URL ─ parseGitHubUrl (client pre-check) ─ POST {url} ─ parseGitHubUrl (server)
  file?  → fetchRaw(rawUrl)
  dir?   → resolveDefaultRef → BFS contents API (≤40 dirs, ≤300 entries)
           → isSourceEntry + rankEntry → toFileRef → fetchRaw
fetchRaw: https + raw.githubusercontent.com only, redirect:"manual", ≤2 hops,
          Content-Length and streamed byte cap 96000, fatal UTF-8, no NUL, 12 s abort
```

## Fallback chains

### F1 — Exorcism engine

`Gemini → Groq → OpenRouter → built-in deterministic engine`. The built-in engine is
not just the last resort. It also runs first (to give the model findings as context)
and last (to re-verify any accepted model output).

### F2 — Sandbox runner

| Language | Chain |
| --- | --- |
| `javascript`, `typescript`, `tsx` | Blob Web Worker only (5 s watchdog). No remote fallback. |
| `python` | Pyodide worker (`/pyodide/pyodide.js` → jsDelivr 0.27.7 → jsDelivr 0.26.4) → on load failure or 5 s timeout → `/api/run`. A worker `onerror` is an error, not a fallback. |
| `sql` | `lib/localSql.ts` in the browser. `/api/run` also executes SQL locally with transport `local`. |
| all other | `/api/run`: Wandbox → Paiza.IO → Piston → host toolchain (`lib/hostRunner.ts`) → offline diagnostic |

Within `/api/run` the loop stops at the first provider that returned `ok || ran`.
A provider outage advances the chain. A real program failure does not.
Wandbox covers javascript, typescript, tsx, python, java, c, cpp, csharp, go, rust,
ruby, php, bash, sql. Other languages skip to Paiza.IO and Piston.

### F3 — GitHub URL

`file URL → raw fetch` and `repo/folder URL → default branch → breadth-first source file search → raw fetch`.

## Core TypeScript interfaces

`lib/types.ts`:

```ts
type AgentPhase = "idle" | "thinking" | "tool_call" | "executing" | "purified" | "complete";
type StageId    = "input_code" | "glitch_scanner" | "exorcism_reasoning" | "clean_code_output";
type NodeStatus = "pending" | "active" | "done" | "error";
type LogLevel   = "info" | "success" | "warn" | "error" | "system" | "code";
type BugSeverity = "critical" | "warning" | "info";
type AiEngineName = "Gemini" | "Groq" | "OpenRouter" | "Heuristic";

interface BugFinding { id; title; severity; line; column; message; hint; fixable; snippet; category?; fix? }
interface AppliedFix { id; title; line; description }
interface ExorcismSummary { detected; fixed; unresolved; lines; chars; critical; warning; info; healthBefore?; healthAfter? }
interface ExorcismReport { original; fixed; findings; appliedFixes; remaining; summary }
interface AgentEvent {
  seq: number; phase: AgentPhase; stage: StageId | null; nodeStatus: NodeStatus | null;
  level: LogLevel; message: string; progress: number; ts: string;
  bug?: BugFinding; summary?: ExorcismSummary; finalCode?: string; originalCode?: string;
  findings?: BugFinding[]; appliedFixes?: AppliedFix[]; engine?: EngineInfo;
}
```

`lib/languages.ts`:

```ts
interface RunnerLanguage { id: LanguageId; label; short; extension; paiza; piston?; local: boolean; note? }
type RuntimeMatch =
  | { ok: true; detected: LanguageDetection | null }
  | { ok: false; detected: LanguageDetection | null; selected: RunnerLanguage; message: string };
const DETECTION_MIN_SCORE = 4;
```

`lib/runner.ts`:

```ts
type RemoteRunStatus = "success" | "error" | "timeout";
type RunnerTransport = "paiza" | "wandbox" | "piston" | "local" | "none";
interface RemoteRunResult {
  ok; status: RemoteRunStatus; language; languageLabel; stdout; stderr; build;
  exitCode: string | null; duration; memory; message?; transport?; ran?; networkError?;
}
```

`hooks/useCodeSandbox.ts`:

```ts
type SandboxStatus = "idle" | "running" | "complete" | "error" | "timeout";
type SandboxMode = "local" | "remote";           // badge in the Sandbox tab
type RunPurpose = "sandbox" | "smoke";
// worker protocol
type WorkerMsg = { kind: "stdout" | "stderr"; text: string } | { kind: "done"; text: "0" | "1" | "unavailable" };
```

`lib/github.ts`: `GitHubFileRef`, `GitHubDirectoryRef`, `GitHubLocation`,
`GitHubSummonSuccess {ok:true, code, owner, repo, ref, path, filename, language, lines}`,
`GitHubSummonFailure {ok:false, message}`, `parseGitHubUrl()`, `parseGitHubFileUrl()`.

`lib/diff.ts`: `DiffLine {kind: "same"|"removed"|"added"; text; oldLine: number|null; newLine: number|null}`, `diffLines()`, `diffStats()`.

`lib/liveEngine.ts`: `LiveBug`, `LiveExorcism {code, engine, note, bugs}`, `LiveRewriteCheck`, `validateFullRewrite()`, `tryLiveExorcism()`.

`lib/apiSigils.ts`: `ApiSigils {gemini, groq, openrouter}`, `API_SIGIL_HEADERS`, `API_SIGILS_STORAGE_KEY = "necrocode.api-sigils.v1"`.

## SSE-to-3D state mapping

Phase labels come from `PHASE_META` in `components/StatusPill.tsx` and the phase map in `ControlPanel.tsx`.
Which stage an event carries is decided by `buildScript()` in the stream route.

| Server phase | Label | Aura (`auraFromState`) | Emitted by `buildScript` |
| --- | --- | --- | --- |
| `idle` | Dormant | `idle` `#7C3AED` | first system banner |
| `thinking` | Channelling | `purple` `#9D4EDD`, or `crimson` once `bugCount > 0` | received-artifact line, directive lines, `input_code` start, `exorcism_reasoning` start |
| `tool_call` | Scanning | same | `glitch_scanner` start |
| `executing` | Exorcising | same | log lines inside `input_code`, `glitch_scanner`, `exorcism_reasoning`, `clean_code_output`, and the closing summary lines |
| `purified` | Verifying | same | one event on `clean_code_output` carrying the final payload |
| `complete` | Purified | `green` `#00FF66` if `unresolved === 0`, else `crimson` `#FF003C` | final event, `progress: 100` |

`STATUS_HEX` in the altar: pending `#6B5E45`, active `#9D4EDD`, done `#00FF66`, error `#FF003C`.
The 2D view in `AgentCanvas.tsx` uses its own `STATUS_HEX` with pending `#8A7D62`.

Altar tuning constants (`ExecutionGraph3D.tsx`): `CAMERA_Z 5.4`, `CAMERA_FOV 45`,
seals at `(±2.75, ±1.58)`, `CONDUIT_Z -0.9`, `RELIC_SCALE 1.9`, `SKULL_Y 0.28`,
`ROAR_SECONDS 1.5`, `BURN_SECONDS 2.4`, `SHOCKWAVE_POOL 3`, `BAT_SWARM_SECONDS 1.8`.

## Components

| Component | File | Role |
| --- | --- | --- |
| `Home` | `app/page.tsx` | Composes hooks, header, three docks, mobile tabs, overlays |
| `ControlPanel` | `components/ControlPanel.tsx` | Editor, presets, upload, GitHub form, language select, run button |
| `AgentCanvas` | `components/AgentCanvas.tsx` | Chooses 3D or 2D, HUD, seal popup, timeline, climax flash |
| `ExecutionGraph3D` | `components/three/ExecutionGraph3D.tsx` | The Ritual Altar scene (1820 lines) |
| `HorrorBackdrop` | `components/three/HorrorBackdrop.tsx` | Full-screen embers and wireframe relic |
| `Terminal` | `components/Terminal.tsx` | Logs, Spectral Diff, Sandbox, copy, export, Gen Test |
| `ExportMenu` | `components/ExportMenu.tsx` | Accessible export dropdown |
| `FxMenu` | `components/FxMenu.tsx` | BGM, 3D Audio FX, CRT, Fog, 2D/3D switch |
| `HistoryDrawer` | `components/HistoryDrawer.tsx` | Last-10 drawer |
| `ApiSigilsModal` | `components/ApiSigilsModal.tsx` | BYOK key entry |
| `BatSwarmOverlay` | `components/BatSwarmOverlay.tsx` | Page-wide bat silhouettes |
| `WebGLBoundary` | `components/WebGLBoundary.tsx` | Error boundary and `supportsWebGL()` |
| `NeonButton`, `ToggleButton`, `StatusPill`, `SigilFrame` | `components/*.tsx` | Present but not imported by the current page (see tasks, Epic 14) |

## Persistence

| Key | Owner | Notes |
| --- | --- | --- |
| `necrocode.api-sigils.v1` | `lib/useApiSigils.ts` | Written only when a key exists; synced across tabs |
| `necrocode.grimoire-history.v1` | `lib/useGrimoireHistory.ts` | ≤10 entries, quota-safe |

FX and audio toggles (`UiSettings`) live in React state and reset on reload.

## Anti-hang budget

| Guard | Value | File |
| --- | --- | --- |
| JS/TS/TSX worker | 5000 ms | `hooks/useCodeSandbox.ts` `LOCAL_TIMEOUT_MS` |
| Pyodide load or run | 5000 ms, then remote | `PYODIDE_TIMEOUT_MS` |
| Client remote fetch | 30000 ms | `REMOTE_TIMEOUT_MS` |
| Each cloud request | 10000 ms | `lib/runner.ts` `RUN_DEADLINE_MS` |
| Paiza poll interval | 450 ms | `POLL_INTERVAL_MS` |
| Piston `run_timeout` / `compile_timeout` | 5000 / 6000 ms | `executePiston` |
| Host toolchain step | 5000 ms, 1,000,000 bytes | `lib/hostRunner.ts` |
| Live provider | 8000 ms | `lib/liveEngine.ts` `PROVIDER_TIMEOUT_MS` |
| GitHub fetch | 12000 ms, 2 redirects | `app/api/github/route.ts` |
| LCS diff | 4,000,000 cells | `lib/diff.ts` `MAX_LCS_CELLS` |
| Terminal buffer | 120 lines | `MAX_LINES` |
| Route duration | 60 s | `maxDuration` |
| Injected loop guard | 10000 iterations | `lib/exorcist.ts` `__necroGuardN` |
| Source / output | 24000 chars each | `lib/runner.ts` |
| Artifact / directive | 400000 / 500 chars | stream and exorcise routes |

## Correctness properties

Each property is a statement that must hold for every input. File references name where it is enforced.

- **P1 — Built-in engine always runs.** For every request that reaches `handle()`, `exorciseArtifact` runs before any network call. *Enforced:* `app/api/agent/stream/route.ts` (`baseReport`), `app/api/exorcise/route.ts`.
- **P2 — Model output is never trusted.** A live rewrite reaches the user only after `usableCode` and `validateFullRewrite` pass and `exorciseArtifact` has re-scanned it; `fixed`, `remaining` and `healthAfter` come from that re-scan. *Enforced:* `lib/liveEngine.ts` (lines around `tryLiveExorcism`), stream route.
- **P3 — Fixed means gone.** A fix is counted in `summary.fixed` only if its `id:line` is absent from `remaining`. *Enforced:* stream route `summary`.
- **P4 — Edits are safe.** Applied edits have integer, in-range, non-overlapping spans and contain no backslash-letter escape. *Enforced:* `safeEdits`, `applyEdits` in `lib/exorcist.ts`.
- **P5 — No shortening by truncation.** `meta.fullFile` is true only when the purified artifact has at least as many lines as the original, and placeholder text is rejected. *Enforced:* `/api/exorcise`, `PLACEHOLDER` in `lib/liveEngine.ts`.
- **P6 — Keys stay out of payloads.** Sigils travel only in headers; `normalizeApiSigils` trims and caps to 600 chars; history and reports never contain them. *Enforced:* `lib/apiSigils.ts`, `lib/history.ts`, `lib/report.ts`.
- **P7 — Real output only.** No stdout, stderr or exit code is synthesized. Only the smoke harness appends `ALL SMOKE TESTS PASSED`, and only for a successful `smoke` run. *Enforced:* `lib/runner.ts` header, `app/api/run/route.ts` offline path, `hooks/useCodeSandbox.ts`.
- **P8 — Failure is a status, not output.** A timeout sets `status: "timeout"`; Pyodide unavailability posts `done "unavailable"` and is never printed. *Enforced:* `hooks/useCodeSandbox.ts`.
- **P9 — Real program failures stop the chain.** In `/api/run`, a result with `ran: true` is returned as is. Only outages advance to the next provider. *Enforced:* `app/api/run/route.ts`.
- **P10 — Every run is bounded.** Each runner path has a numeric deadline (see Anti-hang budget); no code path awaits an unbounded external call. *Enforced:* files in the budget table.
- **P11 — Sealed JS sandbox.** Inside the JS worker, network globals throw and cannot be redefined. *Enforced:* `JS_WORKER_SOURCE` in `hooks/useCodeSandbox.ts`.
- **P12 — GitHub fetch is host-pinned.** Only `api.github.com` and `raw.githubusercontent.com` over HTTPS are contacted, redirects are manual and capped, and files are never truncated. *Enforced:* `app/api/github/route.ts`, `lib/github.ts`.
- **P13 — Seal status mirrors events.** A seal changes only when an `AgentEvent` carries its `stage` and `nodeStatus`. *Enforced:* `lib/useAgentStream.ts`, `AgentCanvas.tsx`.
- **P14 — Single aura source.** Aura is computed only by `auraFromState`. *Enforced:* `lib/aura.ts`, `app/page.tsx`.
- **P15 — Diff is lossless.** Concatenating `same` and `removed` lines reproduces the (normalized) original; `same` and `added` reproduces the purified text. *Enforced:* `lib/diff.ts`.
- **P16 — Patch applies.** `buildUnifiedPatch` returns `null` when nothing changed and otherwise emits hunks whose counts match their bodies, including no-newline markers. *Enforced:* `lib/report.ts`.
- **P17 — Pre-flight is conservative.** A run is blocked only when all four conditions of `checkRuntimeMatch` hold. *Enforced:* `lib/languages.ts`.
- **P18 — Graceful 2D.** The page stays functional with no WebGL. *Enforced:* `components/WebGLBoundary.tsx`, `AgentCanvas.tsx`.

## Error handling

| Case | Behavior |
| --- | --- |
| Invalid JSON to `/api/run` | 400 `invalid JSON` message |
| Missing language or code to `/api/run` | 400 |
| Provider crash in `/api/run` | `crashed()` result, chain continues |
| Everything offline, no host toolchain | 200 with `[OFFLINE COMPILER NOT INSTALLED]` diagnostic |
| `/api/exorcise` live failure | 200, `liveUsed:false`, `fallbackReason` |
| Empty code to `/api/exorcise` | 400 |
| `/api/github` | 400, 401, 404, 413, 415, 422, 429, 502, 504 (see Requirement 9) |
| Stream interrupted | UI error text, run state ends |

## Audit corrections (previous docs vs code)

| Claim in older docs | Reality |
| --- | --- |
| 29 supported runtimes | 31 (`RUNNER_LANGUAGES`) |
| Analyzer is JS/TS/TSX only | All 31 languages go through `exorciseArtifact` and `analyzeCode` flavors |
| Sandbox is Paiza.IO only; JS worker timeout 2 s | Wandbox → Paiza → Piston → host; JS timeout 5 s; Pyodide and SQL run in the browser |
| Remote deadline 20 s / 25 s | 10 s per request, 30 s client watchdog |
| "Myers" diff | Prefix/suffix trim plus LCS table |
| UI warns before the first remote run | No such warning in the UI, only a `remote` badge |
| `// summon kiro` easter egg | Not implemented |
| Persisted FX and audio settings | In-memory only |
| `.glass-strip*`, `.sigil-corner`, `.rune-border`, `.horror-panel` CSS | Referenced by `SigilFrame.tsx` and `ApiSigilsModal.tsx` but not defined in `app/globals.css` or `tailwind.config.ts` |

## Testing strategy

The repository has no automated test suite and this spec adds none. Verification is
`npm run lint`, `npx tsc --noEmit`, `npm run build`, and the manual scenarios in `README.md`.
Properties P1–P18 are written so they can become property-based tests later.
