# Implementation Plan — NecroCode Exorcist

> Rule: a task is `[x]` only if the code exists in the named file. Open work stays `[ ]`.
> Requirement IDs refer to `requirements.md`. Epics follow the order the system was built.

## Epic 1 — Foundation and shared contract

- [x] 1. Project scaffold
  - [x] 1.1 Next.js 15 App Router, React 19, strict TypeScript, Tailwind. `package.json`, `tsconfig.json`, `next.config.mjs`, `postcss.config.mjs`, `.eslintrc.json`
  - [x] 1.2 Root layout, fonts (Cinzel Decorative, Space Grotesk, JetBrains Mono), metadata, viewport. `app/layout.tsx`, `app/icon.svg`
  - [x] 1.3 Tailwind horror tokens, shadows, keyframes. `tailwind.config.ts`
  - [x] 1.4 MIT license. `LICENSE`
- [x] 2. Shared types and stage definitions. `lib/types.ts` (`AgentEvent`, `WORKFLOW_STAGES`, `DEFAULT_ENGINE`) _R3_
- [x] 3. Aura state machine. `lib/aura.ts` (`AuraState`, `AURA_HEX`, `auraFromState`) _R1.5_
- [x] 4. Cursed presets and default artifact. `lib/cursedCode.ts` (8 artifacts), `lib/presets.ts`

## Epic 2 — Deterministic exorcism engine

- [x] 5. Masking tokenizer and syntax checks. `lib/analyzer.ts` (`maskCode`, `syntaxFindings`) _R2.3, R2.4_
- [x] 6. Rule table with per-flavor filtering (js, brace, py, ruby, shell, vb, func, sql). `lib/analyzer.ts` (`RULES`, `flavorFor`, `analyzeCode`, `exorciseCode`) _R2_
- [x] 7. Edit-based scanner and fixer. `lib/exorcist.ts` (`scanForIssues`, `safeEdits`, `applyEdits`, `exorciseArtifact`) _R2.5–R2.9_
  - [x] 7.1 Division by zero, off-by-one, assignment in condition, loose equality, legacy `var`, `eval`
  - [x] 7.2 Python: mutable default, bare except, `== True`, `range(len())` (`purifyPythonHeuristics`)
  - [x] 7.3 C/C++, Java, C#, Go, Rust specific rules (missing `return 0`, `delete[]`, reference equality, nil map, immutable `let mut`)
  - [x] 7.4 Anti-hang loop guard (`__necroGuardN`, 10000 iterations)
- [x] 8. 31-language registry, filename aliases, Paiza and Piston ids. `lib/languages.ts` (`RUNNER_LANGUAGES`, `languageIdFromFilename`) _R2.1_
- [x] 9. Health score and tiers. `lib/report.ts` (`HEALTH_WEIGHTS`, `healthScore`, `healthTier`) _R2.10_
- [x] 10. Decorative syntax highlighter. `lib/highlight.ts`

## Epic 3 — SSE stream and client hook

- [x] 11. Streaming route with scripted stages and limits. `app/api/agent/stream/route.ts` (`buildScript`, `handle`, `GET`, `POST`) _R3_
- [x] 12. JSON exorcise route for tooling. `app/api/exorcise/route.ts` _R4.10_
- [x] 13. Client stream hook (POST fetch, SSE frame parser, abort, restore). `lib/useAgentStream.ts` _R3.9, R3.10_
- [x] 14. Sound mapping of events. `lib/sfxMap.ts` _R11.4_

## Epic 4 — BYOK live engine

- [x] 15. Key storage and header contract. `lib/apiSigils.ts`, `lib/useApiSigils.ts` _R4.1, R4.9_
- [x] 16. Provider calls with 8 s timeout and JSON parsing. `lib/liveEngine.ts` (`tryLiveExorcism`) _R4.2–R4.4_
- [x] 17. Rewrite validation (placeholders, balance, length, escapes, locked baseline). `lib/liveEngine.ts` (`usableCode`, `validateFullRewrite`, `missingLockedLines`) _R4.5, R4.12_
- [x] 18. Built-in re-scan of accepted live output, with a second validation before the live engine is credited. `app/api/agent/stream/route.ts` (`liveAccepted`) _R4.6, R4.13_
- [x] 19. API Sigils modal and engine badge. `components/ApiSigilsModal.tsx`, `app/page.tsx` _R4.8_

## Epic 5 — 3D Ritual Altar

- [x] 20. Altar scene: seals, soul-chain conduits, skull relic, fire, pedestal, ash. `components/three/ExecutionGraph3D.tsx` _R1.1_
- [x] 21. Orbit controls, seal selection, clear on miss. `components/three/ExecutionGraph3D.tsx` _R1.2_
- [x] 22. Roar, burn, shockwave and zoom pulse effects with reduced-motion guard. `components/three/ExecutionGraph3D.tsx` _R1.6_
- [x] 23. Ritual bats in the scene and DOM overlay. `components/three/ExecutionGraph3D.tsx`, `components/BatSwarmOverlay.tsx`, `lib/sound.ts` _R1.7_
- [x] 24. Altar host with HUD, popup, timeline, climax flash, 2D view. `components/AgentCanvas.tsx` _R1.3, R1.12_
- [x] 25. Full-screen backdrop. `components/three/HorrorBackdrop.tsx` _R1.9_
- [x] 26. WebGL support probe and error boundary. `components/WebGLBoundary.tsx` _R1.8_
- [x] 27. Console guard for a known three.js deprecation warning. `lib/three-runtime.ts`

## Epic 6 — Dashboard shell and gothic design

- [x] 28. Three-dock desktop layout and mobile tab list. `app/page.tsx` _R1.11_
- [x] 29. Editor dock: presets, upload, highlighting, line gutter, directive, language select. `components/ControlPanel.tsx`
- [x] 30. Gothic CSS: fog, CRT, vignettes, tendrils, glass docks, shake, flash. `app/globals.css` _R11.6, R11.7_
- [x] 31. FX and audio menu with 2D/3D switch. `components/FxMenu.tsx`, `lib/useUiSettings.ts` _R11.5_
- [x] 32. Header, error banner, Auto Demo. `app/page.tsx`

## Epic 7 — Audio

- [x] 33. BGM loop, surge, fades, autoplay unlock. `lib/horrorAudio.ts`, `public/audio/horror-bgm.mp3` _R11.1–R11.3_
- [x] 34. Synthesized SFX recipes. `lib/useCyberSound.ts` _R11.4_
- [x] 35. Bat-flutter noise effect. `lib/sound.ts`

## Epic 8 — Spectral Diff, report and patch

- [x] 36. Prefix/suffix trim plus LCS diff with cell cap. `lib/diff.ts` _R5.1–R5.4_
- [x] 37. Diff tab with stats badge and empty states. `components/Terminal.tsx` _R5.5, R5.6_
- [x] 38. Auto Demo switches to the Diff tab. `components/Terminal.tsx` (`autoDemoNonce`) _R5.7_
- [x] 39. Unified patch builder and safe path. `lib/report.ts` (`buildUnifiedPatch`, `patchPath`) _R6.4–R6.6_
- [x] 40. Markdown autopsy report. `lib/report.ts` (`buildAutopsyReport`) _R6.2, R6.3_
- [x] 41. Export menu and downloads (`.md`, `.patch`, artifact), copy fallback. `components/ExportMenu.tsx`, `components/Terminal.tsx` _R6.1, R6.7–R6.9_

## Epic 9 — Sandbox runner

- [x] 42. JS/TS/TSX Blob worker with sucrase, sealed network, 5 s watchdog. `hooks/useCodeSandbox.ts` _R7.1–R7.3_
- [x] 43. Auto-invocation of safe top-level functions. `hooks/useCodeSandbox.ts` _R7.15_
- [x] 44. Pyodide worker with three load sources and remote fallback. `hooks/useCodeSandbox.ts` _R7.4, R7.5_
- [x] 45. In-browser SQL engine. `lib/localSql.ts`, `hooks/useCodeSandbox.ts` _R7.6_
- [x] 46. Wandbox, Paiza and Piston providers with offline classification. `lib/runner.ts` _R7.8, R7.12_
- [x] 47. Host toolchain runner. `lib/hostRunner.ts` _R7.9_
- [x] 48. `/api/run` chain, transpile, offline diagnostic. `app/api/run/route.ts` _R7.7–R7.13_
- [x] 49. Barrel export. `lib/useCodeSandbox.ts`
- [x] 50. Sandbox tab with `local`/`remote` badge and 120-line buffer. `components/Terminal.tsx` _R7.11, R7.14_

## Epic 10 — Runtime pre-flight and smoke tests

- [x] 51. Signature scoring and `checkRuntimeMatch`. `lib/languages.ts` _R8.1, R8.2_
- [x] 52. Live auto-detection while typing. `components/ControlPanel.tsx` _R8.3, R8.4_
- [x] 53. Smoke harness builder and pass rule. `lib/smokeTest.ts` _R8.5–R8.7_
- [x] 54. Gen Test button and result chip. `components/Terminal.tsx`

## Epic 11 — GitHub summoning

- [x] 55. URL parser for repo, tree, blob, raw and raw host forms, with `ambiguousSegments` on file refs. `lib/github.ts` _R9.1, R9.2_
- [x] 56. Repo/folder BFS and source ranking. `app/api/github/route.ts` (`findBestFile`, `isSourceEntry`, `rankEntry`) _R9.3, R9.4_
- [x] 57. Host-pinned capped fetch. `app/api/github/route.ts` (`fetchRaw`, `readCapped`, `summonFile`) _R9.5–R9.9_
- [x] 58. GitHub form in the editor dock. `components/ControlPanel.tsx` _R9.10_

## Epic 12 — History

- [x] 59. Entry model, slimming, fingerprint, caps. `lib/history.ts` _R10.1, R10.2, R10.4_
- [x] 60. Quota-safe persistence hook. `lib/useGrimoireHistory.ts` _R10.3_
- [x] 61. History drawer and restore. `components/HistoryDrawer.tsx`, `app/page.tsx` _R10.5, R10.6_

## Epic 13 — Kiro artifacts and documentation

- [x] 62. Spec, steering and hooks synced with the code. `.kiro/specs/necrocode-exorcist/*`, `.kiro/steering/{product,tech,structure}.md`, `.kiro/hooks/*.kiro.hook` _R13_
- [x] 63. `.gitignore` leaves `.kiro/` tracked. `.gitignore` _R13.1_
- [x] 64. README and Devpost write-up corrected to match the code. `README.md`, `DEVPOST_SUBMISSION.md`, `docs/DEVPOST.md`
- [x] 65. Archived single-file specs. `docs/spec-history/`

## Epic 14 — Final hardening (latest `main`)

- [x] 66. Exact GitHub file summoning for `blob/`, `raw/` and `raw.githubusercontent.com` URLs. `lib/github.ts` (`ambiguousSegments`), `app/api/github/route.ts` (`resolveExactFile`, `POST`) _R9.1, R9.11, R9.12_
  - [x] 66.1 Try every ref/path split, shortest first, through the Contents API; skip 404s; stop at the first `file`
  - [x] 66.2 Answer 404 "File not found…" when no split matches; propagate other errors
  - [x] 66.3 Return the language from the file extension so the editor selects the runtime. `app/api/github/route.ts` (`summonFile`), `lib/languages.ts` (`languageIdFromFilename`) _R9.13_
- [x] 67. Crash-proof JS/TS/TSX sandbox imports. `hooks/useCodeSandbox.ts` (`moduleStub`, `require`) _R7.2, R7.16_
  - [x] 67.1 Recursive Proxy stub for `next/*`, `@/*` and every npm package; React family keeps its shim
  - [x] 67.2 `then`, `__esModule`, `default`, `Symbol.iterator`, string conversion handled so awaits, ESM interop and spreads work
- [x] 68. Clean module verification line for runs with no stdout. `hooks/useCodeSandbox.ts` (`extractExports`, final block of `onmessage`) _R7.17_
- [x] 69. Locked-baseline live engine. `app/api/agent/stream/route.ts`, `app/api/exorcise/route.ts`, `lib/liveEngine.ts` (`buildSystemPrompt`, `buildUserPrompt`, `validateFullRewrite`) _R4.11–R4.13_
- [x] 70. Behavior-preserving assignment-in-condition repair. `lib/exorcist.ts` (`explicitAssignmentEdits`), `lib/analyzer.ts` (`RULES`) _R2.13_
- [x] 71. Zero-binding repair, `size_t` index, Rust `mut` only after declaration. `lib/exorcist.ts` (`zeroBindings`, `cpp-size-t-index`, `rust-immutable-mutation`) _R2.14, R2.15_
- [x] 72. Java on Wandbox via `prog.java` shim. `lib/runner.ts` (`wandboxJavaSource`, `executeWandbox`) _R7.18_
- [x] 73. Spec, steering and hooks re-synced with the final GitHub file runner. `.kiro/specs/necrocode-exorcist/*`, `.kiro/steering/*.md` _R13_

## Epic 15 — Open work (not implemented)

- [ ] 74. `// summon kiro` easter egg per Requirement 14 (needs product owner sign-off on the behavior). Candidate files: `app/page.tsx`, `lib/sfxMap.ts`, `app/api/agent/stream/route.ts`
- [ ] 75. Define the missing CSS classes `.glass-strip`, `.glass-strip-crimson|violet|stone`, `.sigil-corner`, `.rune-border`, `.horror-panel`, or remove their uses. `components/SigilFrame.tsx`, `components/ApiSigilsModal.tsx`, `app/globals.css`
- [ ] 76. Remove or use `components/NeonButton.tsx`, `components/ToggleButton.tsx`, `components/StatusPill.tsx`, `components/SigilFrame.tsx`, which no page imports today (`PHASE_META` in `StatusPill.tsx` is referenced by the sync hook)
- [ ] 77. Show an in-UI privacy notice before the first remote run. `components/Terminal.tsx` _R12.5_
- [ ] 78. Ship Pyodide under `public/pyodide/` or drop the local source; the first source in the load chain currently always fails. `hooks/useCodeSandbox.ts`
- [ ] 79. Resolve branch names that contain `/` in `/tree/<ref>/<dir>` URLs (blob and raw URLs are done, task 66). `lib/github.ts`, `app/api/github/route.ts` _R9.14_
- [ ] 80. Add rate limiting or an origin check on `/api/run` and `/api/github` (none today); `resolveExactFile` makes up to `n-1` Contents API calls per blob URL. `app/api/run/route.ts`, `app/api/github/route.ts`
- [ ] 81. Persist FX and audio toggles in `localStorage`. `lib/useUiSettings.ts`
- [ ] 82. Automated tests for Properties P1–P18 (and P2b, P2c, P11b, P12b) in `design.md` (no test runner is installed)
- [ ] 83. Replace the diff with true Myers O(ND), or keep LCS and fix the comment in `lib/diff.ts`
- [ ] 84. Update `README.md` and `DEVPOST_SUBMISSION.md` for the latest engine behavior (parenthesised assignment fix, locked baseline, blob URL resolution, Proxy stubs). They still describe the earlier `=` → `==` / `===` repair.
