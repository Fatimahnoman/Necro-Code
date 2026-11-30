# NecroCode — Technology and Engineering Invariants

> Spec: `#[[file:../specs/necrocode-exorcist/design.md]]`. Product rules: `#[[file:product.md]]`.

## Stack

| Layer | Choice |
| --- | --- |
| Framework | Next.js 15 App Router; Node.js route handlers |
| UI | React 19, Tailwind CSS 3, Framer Motion 11, lucide-react |
| 3D | three 0.187, `@react-three/fiber` 9, `@react-three/drei` 10 |
| Language | TypeScript `strict: true`, no `any` |
| TS in sandbox | sucrase (`typescript`, `jsx`, `imports` transforms) |
| Lint | ESLint `next/core-web-vitals` (`.eslintrc.json`) |
| Deploy | Vercel |
| Tests | None installed. Do not add a runner unless asked. |

Package manager: `package-lock.json` and `pnpm-lock.yaml` both exist. Use `npm` for scripts.

## Quality gate

Before any push: `npm run lint`, `npx tsc --noEmit`, `npm run build`, all with zero errors.
When a change touches `lib/types.ts`, `lib/aura.ts`, `lib/languages.ts`, `lib/runner.ts`, or a route handler,
update `.kiro/specs/necrocode-exorcist/` in the same commit. Mark a task `[x]` only if the code exists.

## Runtime rules

- Route handlers export `dynamic = "force-dynamic"` and `runtime = "nodejs"`; heavy ones also `maxDuration = 60`.
- Server-only modules (`analyzer.ts`, `exorcist.ts`, `liveEngine.ts`, `runner.ts`, `hostRunner.ts`, `cursedCode.ts`) must not import React, DOM APIs, or icon packages.
- Client components start with `"use client"`.
- No secrets in code. BYOK keys live in `localStorage["necrocode.api-sigils.v1"]` and travel only as `x-necro-gemini-key`, `x-necro-groq-key`, `x-necro-openrouter-key` headers.
- Optional server env vars: `GEMINI_API_KEY` / `GOOGLE_API_KEY` / `NECROCODE_GEMINI_SIGIL`, `GROQ_API_KEY` / `NECROCODE_GROQ_SIGIL`, `OPENROUTER_API_KEY` / `NECROCODE_OPENROUTER_SIGIL`, `NECROCODE_<GEMINI|GROQ|OPENROUTER>_ENDPOINT`, `PAIZA_API_BASE`, `PAIZA_API_KEY`, `WANDBOX_API_BASE`, `PISTON_API_BASE`, `GITHUB_TOKEN` / `GH_TOKEN`.
- History key: `necrocode.grimoire-history.v1`.
- Shared types are defined once in `lib/types.ts`.

## Engine invariants

- `exorciseArtifact()` runs first for every request and every language. The live model receives the repaired baseline (`baseReport.fixed`) and may not revert it (`validateFullRewrite(..., baseline)`). Live output is verified, then re-scanned by `exorciseArtifact()`.
- Detection and repair are paired: `scanForIssues` emits `Edit {index, length, text}`. Edits that are out of range, overlap, or contain `\\[A-Za-z]` are dropped.
- Analysis is regex plus a masking tokenizer plus bracket stacks. There is no AST. Do not claim one.
- Loop guards use `__necroGuardN` and break after 10000 iterations. Skip loops that already contain `break`, `exit` or `return`.
- Live rewrites are rejected for placeholders, imbalance, shrinkage, NUL, stray escapes, reverted locked repairs, or over 160000 characters.
- Never repair an assignment-in-condition by turning it into an equality test. Parenthesise it (`if ((x = y))`).

## Anti-hang invariants

Every external wait has a number. Do not add an unbounded `await` on I/O.

| Path | Limit |
| --- | --- |
| JS/TS/TSX worker | 5000 ms |
| Pyodide | 5000 ms, then `/api/run` |
| Client remote fetch | 30000 ms |
| Each cloud runner request | 10000 ms |
| Piston run / compile | 5000 / 6000 ms |
| Host toolchain step | 5000 ms, 1,000,000 bytes |
| Live provider | 8000 ms |
| GitHub | 12000 ms, 2 redirects, 96000 bytes, 24000 chars |
| Source and output per run | 24000 chars |
| Artifact | 400000 chars |
| LCS diff | 4,000,000 cells |
| Terminal | 120 lines |

Workers are terminated only after a `done` message or a timer, so stdout is not dropped.
A timeout is a status (`timeout`), never a printed line.

## Sandbox rules

- JS worker: `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource` are sealed with non-writable, non-configurable stubs. `require` returns the React shim for the react family and a recursive Proxy stub (`moduleStub`) for everything else (`next/*`, `@/*`, npm). External packages are never executed.
- The JS worker prints `✓ Module executed cleanly (exit code 0) — verified exports: …` only when the run exited 0 with no stdout. It is a labelled tool status line; do not add other synthetic output.
- `/api/run` chain: Wandbox → Paiza → Piston → host → offline diagnostic. A result with `ran: true` is returned verbatim and ends the chain.
- Provider URLs come from env vars only. Never forward a client-supplied URL.
- TS and TSX are transpiled to JS before the cloud; on transpile error the original source is sent.

## GitHub rules

- Allowed hosts: `github.com`, `www.github.com`, `raw.githubusercontent.com`; API host `api.github.com`.
- `redirect: "manual"`, HTTPS only, at most 2 hops, same host.
- Never truncate a file. Reject with 413 / 415 / 422 as documented.
- Blob, raw and raw-host URLs resolve through `resolveExactFile`: every ref/path split is tried against the Contents API, shortest first, and the first confirmed `file` wins. Branch names with `/` work there.
- Known limit: `/tree/<ref>/<dir>` URLs still take the first segment as the ref. Blob URLs cost up to `n-1` Contents API calls, so set `GITHUB_TOKEN` in production.

## Known gaps (do not paper over)

No rate limiting on any route. No automated tests. Pyodide is not bundled (CDN fallback). `SigilFrame`, `NeonButton`, `ToggleButton`, `StatusPill` are unused. Several CSS classes are undefined. See `tasks.md` Epic 14.

## Accessibility

Real `<button>`s with `aria-label` / `aria-pressed`. Terminal is `role="log"` with `aria-live="polite"`. Modals use `role="dialog"` and close on Escape. Export menu follows the WAI-ARIA menu pattern.
