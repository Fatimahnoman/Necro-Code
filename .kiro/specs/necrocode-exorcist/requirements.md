# Requirements Document — NecroCode Exorcist

> Audited against the code in `app/`, `components/`, `hooks/` and `lib/`.
> Every criterion marked **Implemented** was checked against the named file.
> Requirement 14 describes a feature that is **not implemented**; it is kept
> here so the gap is visible and is tracked as open work in `tasks.md`.

## Introduction

NecroCode is a browser studio that treats a code review as a horror ritual.
A user pastes, uploads, or summons a source file. A hybrid exorcism engine
(always-on deterministic scanner plus an optional bring-your-own-key live LLM
pass) finds real defects and repairs them. The run streams over Server-Sent
Events (SSE) into a 3D Ritual Altar. The result can be diffed, exported as
Markdown or a `git apply` patch, and executed in a sandbox that picks the
safest available runtime.

Design principle: **the costume is the 3D horror UI, the engine is real.**
No progress, finding, fix, or program output is ever invented.

## Glossary

- **System**: the NecroCode Next.js application (client and route handlers).
- **Artifact**: the source text in the editor.
- **Runtime / language**: one of the 31 `LanguageId` values in `lib/languages.ts`.
- **Built-in engine**: `exorciseArtifact()` in `lib/exorcist.ts` (scan and edit)
  with `analyzeCode()` in `lib/analyzer.ts` (masking tokenizer, syntax checks, rules).
- **Live engine**: `tryLiveExorcism()` in `lib/liveEngine.ts` (Gemini, then Groq, then OpenRouter).
- **Hybrid engine**: built-in engine first, optional live rewrite second, built-in re-scan of the live result.
- **Sigils**: user-supplied API keys (`lib/apiSigils.ts`).
- **Ritual Altar**: the 3D scene in `components/three/ExecutionGraph3D.tsx` hosted by `components/AgentCanvas.tsx`.
- **Aura**: `AuraState` in `lib/aura.ts`: `idle`, `crimson`, `purple`, `green`.
- **Seal**: one of four stages in `WORKFLOW_STAGES` (`lib/types.ts`).
- **Spectral Diff**: line diff of original vs purified code (`lib/diff.ts`).
- **Sandbox runner**: `hooks/useCodeSandbox.ts` (client) plus `app/api/run/route.ts` and `lib/runner.ts` (server).
- **Summoning**: loading a public GitHub file or the best source file of a repo/folder (`lib/github.ts`, `app/api/github/route.ts`).

---

### Requirement 1 — 3D Ritual Altar UI

**User story:** As a user, I want the agent run to be a physical ritual I can orbit and inspect, so that every stage is visible instead of hidden behind a spinner.

#### Acceptance criteria (Implemented)

1. WHEN the page loads on a device that supports WebGL and has no reduced-motion preference, THE SYSTEM SHALL render the Ritual Altar with four lancet-window seals (`input_code`, `glitch_scanner`, `exorcism_reasoning`, `clean_code_output`) around a procedural skull relic on a ritual-circle pedestal. (`components/AgentCanvas.tsx`, `components/three/ExecutionGraph3D.tsx`)
2. WHEN the user drags inside the altar, THE SYSTEM SHALL orbit the camera with pan and zoom disabled and a clamped polar angle. (`OrbitControls` in `ExecutionGraph3D.tsx`)
3. WHEN the user clicks a seal, THE SYSTEM SHALL open a detail popup with the stage description, engine name and model, stage latency, total ritual time and severity counts. WHEN the user clicks empty altar space, THE SYSTEM SHALL clear the selection. (`AgentCanvas.tsx`)
4. WHEN an SSE event arrives with a `nodeStatus` for a stage, THE SYSTEM SHALL set that seal to `pending`, `active`, `done` or `error` and colour it from `STATUS_HEX`. THE SYSTEM SHALL NOT change a seal status that no event reported.
5. WHILE the run phase is `idle`, THE SYSTEM SHALL show the `idle` aura. WHILE the run is active and no finding has surfaced, THE SYSTEM SHALL show `purple`. WHILE findings exist, THE SYSTEM SHALL show `crimson`. WHEN the run completes with `unresolved === 0`, THE SYSTEM SHALL show `green`. (`auraFromState` in `lib/aura.ts`)
6. WHEN a run starts, THE SYSTEM SHALL roar the skull, fire a shockwave ring and a camera zoom pulse. WHEN a run completes with aura `green`, THE SYSTEM SHALL play the emerald burn flare. (`ExecutionGraph3D.tsx`: `ROAR_SECONDS`, `SHOCKWAVE_*`, `PULSE_*`, `BURN_SECONDS`)
7. WHEN a run starts, or WHEN the active stage becomes `glitch_scanner` or `exorcism_reasoning`, THE SYSTEM SHALL release a bat swarm in the scene and as a page-wide DOM overlay, subject to a cooldown. (`RitualBats`, `components/BatSwarmOverlay.tsx`)
8. IF WebGL is unsupported, OR the user prefers reduced motion, OR the user selects the 2D mode, OR the 3D canvas throws or loses its context, THEN THE SYSTEM SHALL render the 2D `RitualGraph2D` stage list and show a fallback chip with the reason. (`supportsWebGL`, `WebGLBoundary`, `graphMode`)
9. IF the full-screen backdrop canvas fails, THEN THE SYSTEM SHALL render a CSS radial-gradient fallback and keep the dashboard usable. (`app/page.tsx`, `components/three/HorrorBackdrop.tsx`)
10. THE SYSTEM SHALL cap canvas pixel ratio at `[1, 1.8]` for the altar and `[1, 1.6]` for the backdrop, and SHALL NOT load external 3D models, textures or HDRIs.
11. WHEN the viewport is narrower than 1024 px, THE SYSTEM SHALL show one panel at a time through a Spellbook / 3D Altar / Autopsy tab list. WHEN the viewport is 1024 px or wider, THE SYSTEM SHALL show the three docks side by side. (`app/page.tsx`)
12. WHEN a run ends, THE SYSTEM SHALL play a DOM climax flash: emerald when `summary.unresolved === 0`, crimson otherwise. (`AgentCanvas.tsx`)

---

### Requirement 2 — 31-language hybrid exorcism engine

**User story:** As a developer, I want deterministic, safe repairs for many languages, so that the tool is useful with no API key and no network.

#### Acceptance criteria (Implemented)

1. THE SYSTEM SHALL support exactly the 31 languages listed in `RUNNER_LANGUAGES` (`lib/languages.ts`): javascript, typescript, tsx, python, java, c, cpp, csharp, go, rust, ruby, php, kotlin, swift, scala, haskell, elixir, fsharp, d, perl, r, bash, sql, scheme, commonlisp, vb, objectivec, coffeescript, cobol, powershell, lua.
2. WHEN `/api/agent/stream` receives code, THE SYSTEM SHALL always run `exorciseArtifact(code, language)` first, regardless of language, file size or API keys. (`app/api/agent/stream/route.ts`)
3. THE SYSTEM SHALL mask string, template and comment bodies before pattern matching so that rules never fire inside strings or comments. (`maskCode` in `lib/analyzer.ts`)
4. THE SYSTEM SHALL report syntax findings: unterminated string, stray closer, mismatched bracket, unclosed bracket. (`syntaxFindings`)
5. WHEN the built-in engine finds an issue it can repair unambiguously, THE SYSTEM SHALL create concrete `Edit {index, length, text}` records so that detection and repair stay paired. (`scanForIssues` in `lib/exorcist.ts`)
6. IF an edit is out of range, non-integer, overlaps an accepted edit, or contains a backslash escape such as `\def`, THEN THE SYSTEM SHALL drop that edit. (`safeEdits`, `applyEdits`)
7. WHEN a fix is applied, THE SYSTEM SHALL re-scan the purified code and SHALL count the fix as applied only when its `id:line` no longer appears in the residual findings. (`summary.fixed` in the stream route)
8. IF an issue has no safe automatic repair, THEN THE SYSTEM SHALL report it as unresolved and SHALL NOT guess a rewrite.
9. WHEN the engine injects a loop guard into an unbounded loop, THE SYSTEM SHALL use a counter that breaks after 10000 iterations, and SHALL skip loops whose body already contains `break`, `exit` or `return`, and `do { } while (true)` tails.
10. THE SYSTEM SHALL compute a Code Health and Security Score as `clamp(100 - 15*critical - 6*warning - 2*info, 0, 100)` and SHALL classify it as `pure` (80 or more), `haunted` (50 or more) or `cursed`. (`lib/report.ts`)
11. WHEN the language id is unknown, THE SYSTEM SHALL fall back to `javascript`. (`isLanguageId` in the stream route)
12. WHEN the request omits code or sends only whitespace, THE SYSTEM SHALL substitute `DEFAULT_CURSED_CODE`. WHEN code exceeds 400000 characters, THE SYSTEM SHALL truncate it and emit a warning log.
13. WHEN the engine repairs an assignment inside an `if` or `while` condition, THE SYSTEM SHALL wrap the assignment in explicit parentheses (`if ((x = y))`) and SHALL NOT rewrite it as an equality test, so that the runtime truthiness is unchanged. (`explicitAssignmentEdits` in `lib/exorcist.ts`, `assignment-in-condition` in `lib/analyzer.ts`)
14. WHEN the engine repairs a division by a variable named like a zero divisor, THE SYSTEM SHALL change the zero binding itself (`zero = 0` becomes `zero = 1`) and SHALL NOT replace the use site, so that the binding is never left unused. (`zeroBindings` in `lib/exorcist.ts`)
15. WHEN a C or C++ loop compares an `int` index declared on the same line with `<= x.size()`, THE SYSTEM SHALL report `cpp-size-t-index` and change the declaration to `size_t`. WHEN a Rust `let` binding is mutated, THE SYSTEM SHALL add `mut` only if the mutation appears after the declaration. (`lib/exorcist.ts`)

---

### Requirement 3 — SSE exorcism stream

**User story:** As a user, I want the server to narrate every step in real time, so that the 3D scene reflects real work.

#### Acceptance criteria (Implemented)

1. WHEN a client sends `POST /api/agent/stream` with `{code, directive, language}` (or `GET` with query parameters), THE SYSTEM SHALL respond with `Content-Type: text/event-stream; charset=utf-8` and `Cache-Control: no-cache, no-transform`.
2. THE SYSTEM SHALL frame every event as `event: agent\ndata: <JSON AgentEvent>\n\n`, with a monotonically increasing `seq` starting at 0.
3. THE SYSTEM SHALL emit events in this order: banner, received-artifact line, optional warnings, stage `input_code`, stage `glitch_scanner` (one log per finding, at most 60), stage `exorcism_reasoning` (at most 60 fix logs), stage `clean_code_output` (code lines, at most 4000), a `purified` event, summary lines, and a final `complete` event.
4. THE SYSTEM SHALL set `progress` to 100 on the `complete` event and to `min(99, round(advanced / 4 * 100))` before it.
5. WHEN the `purified` and `complete` events are emitted, THE SYSTEM SHALL attach `summary`, `finalCode`, `originalCode`, `findings` and `appliedFixes`.
6. THE SYSTEM SHALL attach the active `engine` to every event.
7. WHEN the client disconnects, THE SYSTEM SHALL close the stream controller without raising an error.
8. THE SYSTEM SHALL cap directives at 500 characters and the route at `maxDuration = 60`.
9. IF the stream ends before a `complete` event, THEN THE SYSTEM SHALL show "The séance ended before the final seal was drawn." IF the HTTP status is not OK, THEN THE SYSTEM SHALL show "The séance refused the artifact (HTTP n)." (`lib/useAgentStream.ts`)
10. WHEN the user aborts or resets, THE SYSTEM SHALL cancel the in-flight fetch and return to `idle`.

---

### Requirement 4 — BYOK live engine with zero-hallucination guards

**User story:** As a user with my own API keys, I want an LLM rewrite, so that I can get repairs beyond the built-in rules, without trusting unverified output.

#### Acceptance criteria (Implemented)

1. THE SYSTEM SHALL store sigils only in browser `localStorage` under `necrocode.api-sigils.v1` and SHALL send them only as the headers `x-necro-gemini-key`, `x-necro-groq-key` and `x-necro-openrouter-key`. THE SYSTEM SHALL NOT place keys in request bodies, SSE payloads, history entries or exported reports.
2. WHERE at least one sigil is present, THE SYSTEM SHALL try providers in the order Gemini (`gemini-2.5-flash`), Groq (`llama-3.3-70b-versatile`), OpenRouter (`openrouter/auto`) and skip providers with an empty key.
3. THE SYSTEM SHALL abort each provider request after 8000 ms (`PROVIDER_TIMEOUT_MS`).
4. IF a provider returns non-OK, throws, times out, or fails validation, THEN THE SYSTEM SHALL continue to the next provider, and IF all fail, THEN THE SYSTEM SHALL keep the built-in result and the `Heuristic` engine label.
5. THE SYSTEM SHALL reject a live rewrite that is empty, longer than 160000 characters, contains a NUL byte or a stray keyword escape, contains a placeholder phrase (for example "rest of code", "omitted for brevity", `// ...`), has fewer non-blank lines than the original, reverts a locked repair (criterion 11), or has unbalanced `{}` or `()` in the brace-family languages. (`usableCode`, `validateFullRewrite`)
6. WHEN a live rewrite is accepted, THE SYSTEM SHALL run `exorciseArtifact` on it again and SHALL derive `fixed`, `remaining`, `healthAfter` and `unresolved` from that re-scan, not from the model's claims.
7. WHILE no sigil is present and the user supplied a directive, THE SYSTEM SHALL warn that a directive needs a live API sigil and SHALL NOT pretend to follow it.
8. THE SYSTEM SHALL show `LIVE AI ENGINE` or `BUILTIN SAFETY NET` in the header according to the key state and last-run engine.
9. THE SYSTEM SHALL trim each key and cap it at 600 characters. WHERE the server environment provides keys, THE SYSTEM SHALL use client keys first and environment keys to fill gaps. (`resolveSigils`)
10. WHEN `POST /api/exorcise` accepts a live rewrite, THE SYSTEM SHALL return `liveUsed: true`; otherwise it SHALL return `liveUsed: false` with a `fallbackReason` and HTTP 200.
11. WHEN a live provider is called, THE SYSTEM SHALL send it the mechanically repaired baseline (`baseReport.fixed`) as a locked artifact, SHALL instruct it never to revert or reword those repairs, never to turn an assignment-in-condition into an equality test, and to preserve print statements and inline exorcism comments. (`buildSystemPrompt`, `buildUserPrompt`, `app/api/agent/stream/route.ts`, `app/api/exorcise/route.ts`)
12. WHEN `validateFullRewrite(original, candidate, language, baseline)` receives a baseline, THE SYSTEM SHALL reject any candidate that lacks a (whitespace-normalised) line that the deterministic engine changed. (`missingLockedLines`)
13. WHEN `/api/agent/stream` receives a live result, THE SYSTEM SHALL validate it again with `validateFullRewrite(code, live.code, language, baseReport.fixed)` and SHALL report the live engine name only if that check passes; otherwise it SHALL keep the `Heuristic` label and the deterministic result.

---

### Requirement 5 — Myers-style Spectral Diff

**User story:** As a reviewer, I want a line-by-line view of what the exorcism changed, so that I can audit every edit.

> Implementation note: `lib/diff.ts` trims the common prefix and suffix, then runs a
> longest-common-subsequence (LCS) dynamic-programming table on the middle. Its
> comments mention Myers/LCS, but it is an LCS table, not the Myers O(ND) algorithm.
> The requirement below describes the behavior that exists.

#### Acceptance criteria (Implemented)

1. WHEN original and purified code are available, THE SYSTEM SHALL produce `DiffLine {kind, text, oldLine, newLine}` entries with `kind` in `same`, `removed`, `added`, and 1-based line numbers (`null` on the side that has no line).
2. THE SYSTEM SHALL normalize `\r\n` and `\r` to `\n` before diffing, and SHALL return an empty list for empty input.
3. IF the trimmed middle section has more than 4,000,000 table cells (`MAX_LCS_CELLS`), THEN THE SYSTEM SHALL emit all removed lines followed by all added lines instead of building the table.
4. WHEN two backtrace options tie, THE SYSTEM SHALL prefer emitting the `removed` line first.
5. THE SYSTEM SHALL render the diff tab with `-` red rows, `+` green rows and old/new line numbers, with a `-removed/+added` count badge from `diffStats`.
6. IF there is no artifact, THEN THE SYSTEM SHALL show "No artifact to compare". IF there is no change, THEN THE SYSTEM SHALL show "No spectral residue".
7. WHEN the Auto Demo run finishes, THE SYSTEM SHALL switch the right dock to the Diff tab.

---

### Requirement 6 — `.patch`, `.md` and artifact exports

**User story:** As a maintainer, I want to take the result out of the browser as a patch or report, so that I can apply or archive it.

#### Acceptance criteria (Implemented)

1. WHEN a run is complete, THE SYSTEM SHALL offer "Export Report (.md)", "Download Git Patch (.patch)" and "Download Artifact" in an ARIA-compliant menu (arrow keys, Escape, Tab, outside click). (`components/ExportMenu.tsx`, `components/Terminal.tsx`)
2. WHEN the report is exported, THE SYSTEM SHALL download `necrocode-exorcism-report.md` (`text/markdown;charset=utf-8`) containing the title, generated time, engine, language, ritual window, execution time, artifact size, corruption summary table, health score before and after, every detected curse, every applied counter-sigil, and the original and purified code in fenced blocks. (`buildAutopsyReport`)
3. THE SYSTEM SHALL choose a code fence of at least four backticks and lengthen it until the code does not contain it.
4. WHEN the patch is exported, THE SYSTEM SHALL download `necrocode-fix.patch` (`text/x-diff;charset=utf-8`) as a unified diff with `diff --git a/<path> b/<path>`, `---`, `+++`, 3 lines of context, merged hunks and `\ No newline at end of file` markers, so that `git apply` accepts it. (`buildUnifiedPatch`)
5. IF original and purified code are identical, THEN THE SYSTEM SHALL disable the patch item with the reason "No changes to patch".
6. IF the filename contains `..`, a control character or a double quote, or is empty, THEN THE SYSTEM SHALL use `artifact.<ext>` as the patch path. (`patchPath`)
7. WHILE no run has completed, THE SYSTEM SHALL disable the report and patch items with the reason "Available after the ritual completes".
8. WHEN the user clicks Copy, THE SYSTEM SHALL copy the full `finalCode` using the Clipboard API with a `textarea` and `execCommand` fallback.
9. THE SYSTEM SHALL download `purified-artifact.ts` (`text/plain;charset=utf-8`) for "Download Artifact".

---

### Requirement 7 — Hybrid sandbox runner (Web Worker, Pyodide, Wandbox, Paiza, Piston, host)

**User story:** As a user, I want to run the purified code and see its real output, so that I can trust the fix.

#### Acceptance criteria (Implemented)

1. WHEN the selected language is `javascript`, `typescript` or `tsx`, THE SYSTEM SHALL run the code in a Blob-URL Web Worker. For TypeScript and TSX it SHALL first transpile with sucrase. (`runJs` in `hooks/useCodeSandbox.ts`)
2. WHILE code runs in the JS worker, THE SYSTEM SHALL seal `fetch`, `XMLHttpRequest`, `WebSocket` and `EventSource` as non-writable, non-configurable stubs that throw. THE SYSTEM SHALL resolve `react`, `react-dom`, `react/jsx-runtime`, `react/jsx-dev-runtime` and `react-dom/client` to a small React shim, and SHALL resolve every other module (including `next/*`, `@/*` and npm packages) to a recursive Proxy stub (criterion 16).
3. IF the worker does not finish within 5000 ms (`LOCAL_TIMEOUT_MS`), THEN THE SYSTEM SHALL terminate it and set the status to `timeout`.
4. WHEN the selected language is `python`, THE SYSTEM SHALL load Pyodide in a worker from `/pyodide/pyodide.js`, then jsDelivr v0.27.7, then jsDelivr v0.26.4.
5. IF all Pyodide sources fail, OR Pyodide does not finish within 5000 ms (`PYODIDE_TIMEOUT_MS`), THEN THE SYSTEM SHALL terminate the worker and run the code through the remote runner.
6. WHEN the selected language is `sql`, THE SYSTEM SHALL execute the script in the in-browser SQL engine (`lib/localSql.ts`) with no network call, supporting CREATE TABLE, INSERT, UPDATE, DELETE and SELECT with WHERE and ORDER BY.
7. WHEN the selected language is any other language, THE SYSTEM SHALL `POST /api/run {language, code}` with a 30000 ms client watchdog (`REMOTE_TIMEOUT_MS`).
8. WHEN `/api/run` receives a non-SQL request, THE SYSTEM SHALL try providers in this fixed order and stop at the first result with `ok` or `ran`: Wandbox, Paiza.IO, Piston. A real compile or runtime failure SHALL be returned verbatim and SHALL NOT advance the chain.
9. IF no cloud provider ran, THEN THE SYSTEM SHALL try the host toolchain (`lib/hostRunner.ts`) with the original source, using a temporary directory that is removed afterwards.
10. IF the host toolchain is missing and every cloud result was a network failure, THEN THE SYSTEM SHALL return the diagnostic `[OFFLINE COMPILER NOT INSTALLED] ...` in both `message` and `stderr`, and SHALL NOT fabricate stdout.
11. THE SYSTEM SHALL apply these limits: 10000 ms per cloud request (`RUN_DEADLINE_MS`), 24000 characters of source and of output per run, 5000 ms and 1,000,000 bytes per host step, `maxDuration = 60` on the route, and 120 retained terminal lines.
12. WHEN Wandbox reports a container infrastructure error, THE SYSTEM SHALL retry once after 600 ms before reporting `networkError`.
13. WHEN a TypeScript or TSX request reaches the cloud, THE SYSTEM SHALL transpile it to JavaScript first and, IF transpilation throws, SHALL send the original source.
14. THE SYSTEM SHALL label every run with a `local` or `remote` mode badge in the Sandbox tab. (A textual privacy warning is not in the UI today; it is documented in `README.md` and tracked as an open task.)
15. WHEN a JS worker run printed nothing, THE SYSTEM SHALL auto-call up to 40 top-level functions that are not on the unsafe list and print `→ name(args) => value`.
16. THE SYSTEM SHALL build each external-module stub (`moduleStub` in `JS_WORKER_SOURCE`) as a callable, constructible, indexable Proxy whose property reads, calls and `new` return further stubs. It SHALL return `undefined` for `then` (so it is never awaited as a thenable), `true` for `__esModule`, itself for `default`, an empty iterator for `Symbol.iterator`, and its module name for string conversion. THE SYSTEM SHALL NOT execute the external package. Importing a framework or UI module SHALL NOT crash the run.
17. WHEN a JS, TS or TSX run finishes successfully and has written no stdout line, THE SYSTEM SHALL print one status line `✓ Module executed cleanly (exit code 0) — verified exports: <names>`, where the names are the keys of the returned API object, `export` declarations found in the source, auto-callable function names, and the keys of `module.exports` (at most 40), or `none`. THE SYSTEM SHALL NOT print this line when the program printed output or threw.
18. WHEN Wandbox compiles Java, THE SYSTEM SHALL strip the `package` line, drop `public` from the user's class, save the file as `prog.java`, and append a `public class prog` whose `main` calls the user's `main`. (`wandboxJavaSource` in `lib/runner.ts`)

---

### Requirement 8 — Runtime pre-flight and smoke tests

**User story:** As a user, I want to be stopped when the selected runtime obviously does not match my code, so that I do not get a confusing compiler error.

#### Acceptance criteria (Implemented)

1. WHEN the user runs the sandbox or Gen Test, THE SYSTEM SHALL call `checkRuntimeMatch(code, selectedLanguage)`. (`lib/languages.ts`)
2. IF the best detected language scores at least 4, beats the runner-up, is not compatible with the selection, and the selection scores below 3, THEN THE SYSTEM SHALL block the run with `⚠ Language Mismatch: ...` and SHALL NOT execute anything.
3. WHILE the editor content changes, THE SYSTEM SHALL auto-detect the language from signatures and update the selector when detection is clear. (`ControlPanel.tsx`)
4. WHEN the user uploads a file, THE SYSTEM SHALL infer the language from the extension (`languageIdFromFilename`).
5. WHEN the user clicks Gen Test, THE SYSTEM SHALL build a harness (`buildSmokeHarness`) that asserts each extracted JS/TS function exists (at most 40), asserts `callable(...)` for extracted Python functions, and otherwise runs the code unchanged.
6. THE SYSTEM SHALL mark a smoke test as passed only if the run status is `complete`, a remote exit code is `"0"`, and some output line equals `ALL SMOKE TESTS PASSED`.
7. IF a smoke run found no extractable functions, THEN THE SYSTEM SHALL label the result `PASS (Runtime Smoke Check)` or `FAIL (Runtime Smoke Check)`.

---

### Requirement 9 — Universal GitHub repo and file summoning

**User story:** As a user, I want to paste a GitHub URL and have the code appear in the editor, so that I do not have to copy files by hand.

#### Acceptance criteria (Implemented)

1. WHEN the user enters a URL, THE SYSTEM SHALL accept `github.com/<owner>/<repo>`, `/tree/<ref>/<dir>`, `/blob/<ref>/<file>`, `/raw/<ref>/<file>` and `raw.githubusercontent.com/<owner>/<repo>/<ref>/<file>`, with or without a scheme. For `/blob/`, `/raw/` and the raw host, `parseGitHubUrl` SHALL record the segments after the kind as `ambiguousSegments` on the `GitHubFileRef`.
2. IF the URL is over 2048 characters, uses a scheme other than http/https, has credentials or a port, has a host other than `github.com`, `www.github.com` or `raw.githubusercontent.com`, has an invalid owner or repo name, or has a `.`, `..`, backslash or control character in a path segment, THEN THE SYSTEM SHALL reject it with HTTP 400 and a message.
3. WHEN the URL names a repository or folder, THE SYSTEM SHALL resolve the default branch if no ref is given, walk folders breadth-first (at most 40 folders, 300 entries per folder), and pick the best source file by name priority and extension order. A folder containing a source file SHALL win over its sub-folders.
4. THE SYSTEM SHALL exclude README, LICENSE, CHANGELOG and similar documents, lock files, `*.sum`, tool config files and `tsconfig*.json` from candidate selection.
5. THE SYSTEM SHALL fetch file bodies only over HTTPS from `raw.githubusercontent.com`, follow at most 2 redirects manually, and reject any redirect to another host.
6. THE SYSTEM SHALL abort GitHub requests after 12000 ms and answer HTTP 504.
7. IF the file exceeds 96000 bytes or 24000 characters, THEN THE SYSTEM SHALL answer HTTP 413 and SHALL NOT truncate it. IF it contains a NUL byte or invalid UTF-8, THEN HTTP 415. IF it is empty or no source file exists, THEN HTTP 422.
8. IF GitHub returns 403, THEN THE SYSTEM SHALL answer HTTP 429. IF GitHub returns 401, THEN HTTP 401 with "Check GITHUB_TOKEN". IF GitHub returns 404 (including private repositories), THEN HTTP 404.
9. WHERE `GITHUB_TOKEN` or `GH_TOKEN` is set on the server, THE SYSTEM SHALL send it as a bearer token to `api.github.com`.
10. WHEN a summon succeeds, THE SYSTEM SHALL load the code, the repo path as the filename and the inferred language into the editor, and show `owner/repo@ref · N lines · Label`.
11. WHEN a file URL carries `ambiguousSegments`, THE SYSTEM SHALL resolve the exact file with `resolveExactFile`: for each split from the shortest ref to the longest, it SHALL call the GitHub Contents API for `ref = segments[0..split)` and `path = segments[split..]`, SHALL skip a split that answers 404, SHALL stop at the first split whose payload is a single `file`, and SHALL fetch that file's `download_url` through the host-pinned fetch (criterion 5). This makes branch names that contain `/` work for blob and raw URLs.
12. IF no split identifies a file, THEN THE SYSTEM SHALL answer HTTP 404 with "File not found. Check the branch/path; private repositories need GITHUB_TOKEN." IF a split fails with any status other than 404, THEN THE SYSTEM SHALL return that error.
13. WHEN a file is summoned, THE SYSTEM SHALL return `language` from `languageIdFromFilename(file.filename)` (`null` when the extension is unknown), so the editor selects the runtime automatically.
14. THE SYSTEM SHALL NOT resolve branch names that contain `/` in `/tree/<ref>/<dir>` URLs; the first segment after `tree` is the ref (open task).

---

### Requirement 10 — Grimoire history

#### Acceptance criteria (Implemented)

1. WHEN a run completes with a summary, final code and original code, THE SYSTEM SHALL save one entry to `localStorage["necrocode.grimoire-history.v1"]`, de-duplicated by `historyFingerprint`.
2. THE SYSTEM SHALL keep at most 10 entries.
3. IF `localStorage` rejects a write because of quota, THEN THE SYSTEM SHALL retry with fewer entries and, IF one entry still fails, SHALL remove the key.
4. THE SYSTEM SHALL drop `code` level logs and the duplicated code payloads from stored `complete` events (`slimHistoryLogs`).
5. WHEN the user clicks an entry, THE SYSTEM SHALL restore code, directive, filename, language, findings, fixes, engine, summary and logs without re-running, and SHALL NOT save the restore as a new entry.
6. WHEN the user chooses "Clear all", THE SYSTEM SHALL erase every entry.

---

### Requirement 11 — Audio and atmosphere

#### Acceptance criteria (Implemented)

1. WHERE Horror BGM is on (default), THE SYSTEM SHALL loop `/audio/horror-bgm.mp3` at volume 0.22. WHILE a run is active and the stage is not `clean_code_output`, THE SYSTEM SHALL surge to 0.85, easing in over 800 ms and out over 1600 ms.
2. IF the browser blocks autoplay, THEN THE SYSTEM SHALL start playback on the first `pointerdown`, `keydown` or `touchstart`.
3. WHEN Horror BGM is turned off, THE SYSTEM SHALL fade out over 700 ms and pause.
4. WHERE 3D Audio FX is on (default off), THE SYSTEM SHALL play oscillator-synthesized effects (`click`, `dhum`, `node`, `tool`, `scan`, `fix`, `success`, `complete`, `error`, `copy`) chosen by `sfxForEvent`, and SHALL NOT bundle any other audio file.
5. THE SYSTEM SHALL keep the BGM switch and the FX switch independent.
6. THE SYSTEM SHALL provide CRT scanline and fog switches, and SHALL keep all four FX settings in memory only.
7. WHEN the user prefers reduced motion, THE SYSTEM SHALL disable shake, flash, glitch, scanline, vignette-breathing and tendril animations.

---

### Requirement 12 — Accessibility, privacy and resilience

#### Acceptance criteria (Implemented)

1. THE SYSTEM SHALL use real `<button>` elements with `aria-label` or `aria-pressed`, a `role="log"` terminal with `aria-live="polite"`, and `role="dialog"` for the API Sigils modal and the history drawer, both closable with Escape.
2. THE SYSTEM SHALL work with the 3D layer unavailable, using the progress bar, status pill and terminal logs as the source of truth.
3. THE SYSTEM SHALL require no `.env`, database or external 3D asset to run the built-in engine.
4. THE SYSTEM SHALL write user code to no server-side store.
5. WHEN remote execution is used, THE SYSTEM SHALL show the `remote` mode badge, and `README.md` and `DEVPOST_SUBMISSION.md` SHALL state that the code leaves the browser.

---

### Requirement 13 — Kiro-native development artifacts

#### Acceptance criteria (Implemented)

1. THE SYSTEM SHALL keep `.kiro/specs/necrocode-exorcist/{requirements,design,tasks}.md`, `.kiro/steering/{product,tech,structure}.md` and `.kiro/hooks/*.kiro.hook` committed, and `.gitignore` SHALL NOT ignore `.kiro/`.
2. WHEN a file that defines the SSE contract, aura mapping, language registry or runner constants changes, THE hooks SHALL ask the agent to re-sync this spec.
3. THE repository SHALL contain an MIT `LICENSE`.

---

### Requirement 14 — `// summon kiro` easter egg (NOT IMPLEMENTED)

**Status:** absent from `app/`, `components/`, `hooks/`, `lib/` and the git history (verified by search). The behavior below is a proposal that needs the product owner's confirmation before implementation.

#### Proposed acceptance criteria (open)

1. WHEN the editor contains a line whose trimmed text equals `// summon kiro` (case-insensitive) and the user starts a run, THE SYSTEM SHALL emit one extra `system` log line and play the `dhum` effect when 3D Audio FX is on.
2. THE SYSTEM SHALL NOT change findings, fixes, summary, health score, `finalCode` or any sandbox output because of the easter egg.
3. WHILE the user prefers reduced motion, THE SYSTEM SHALL skip any added animation.
