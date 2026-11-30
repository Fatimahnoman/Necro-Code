# NecroCode — Repository Structure

> Keep this map in sync with the tree. Spec: `#[[file:../specs/necrocode-exorcist/design.md]]`.

```
app/
  layout.tsx, page.tsx, globals.css, icon.svg, favicon.ico
  api/agent/stream/route.ts   SSE exorcism (GET, POST)
  api/exorcise/route.ts       JSON exorcism (GET, POST)
  api/run/route.ts            sandbox proxy (POST)
  api/github/route.ts         GitHub summon (POST)
components/
  AgentCanvas.tsx  ApiSigilsModal.tsx  BatSwarmOverlay.tsx  ControlPanel.tsx
  ExportMenu.tsx   FxMenu.tsx          HistoryDrawer.tsx    Terminal.tsx
  WebGLBoundary.tsx
  NeonButton.tsx  ToggleButton.tsx  StatusPill.tsx  SigilFrame.tsx   (not imported by the page)
  three/ExecutionGraph3D.tsx  three/HorrorBackdrop.tsx
hooks/
  useCodeSandbox.ts           Workers, Pyodide, remote runner client
lib/
  types.ts  aura.ts  presets.ts  cursedCode.ts
  languages.ts  analyzer.ts  exorcist.ts  liveEngine.ts  apiSigils.ts
  diff.ts  report.ts  highlight.ts  history.ts  github.ts
  runner.ts  hostRunner.ts  localSql.ts  smokeTest.ts
  useAgentStream.ts  useApiSigils.ts  useGrimoireHistory.ts  useUiSettings.ts
  useCodeSandbox.ts           re-export of hooks/useCodeSandbox.ts
  horrorAudio.ts  useCyberSound.ts  sfxMap.ts  sound.ts  three-runtime.ts
public/audio/horror-bgm.mp3
docs/DEVPOST.md  docs/spec-history/
.kiro/specs/necrocode-exorcist/{requirements,design,tasks}.md
.kiro/steering/{product,tech,structure}.md
.kiro/hooks/*.kiro.hook
DEVPOST_SUBMISSION.md  README.md  LICENSE (MIT)
```

## Module boundaries

| Area | May import | Must not import |
| --- | --- | --- |
| `lib/analyzer.ts`, `exorcist.ts`, `liveEngine.ts`, `runner.ts`, `hostRunner.ts`, `localSql.ts`, `cursedCode.ts` | `lib/types.ts`, `lib/languages.ts`, Node built-ins (`runner.ts`, `hostRunner.ts`) | React, DOM, lucide-react |
| `lib/use*.ts`, `hooks/*` | React, `lib/*` | server-only Node APIs |
| `components/three/*` | R3F, drei, three, `lib/aura.ts`, `lib/types.ts` | route handlers |
| `app/api/*` | `lib/*` | `components/*` |

`localSql.ts` is used by both `hooks/useCodeSandbox.ts` (browser) and `app/api/run/route.ts` (server), so it must stay free of both DOM and Node APIs.

## Naming and conventions

- Components: `PascalCase.tsx`. Hooks: `useThing.ts`. Libraries: `camelCase.ts`.
- Import with the `@/` alias.
- New shared types go in `lib/types.ts`. Component-local prop interfaces stay in the component.
- New runtimes: add to `RUNNER_LANGUAGES` (`lib/languages.ts`), then `WANDBOX_COMPILERS` / `PISTON_LANGUAGES` (`lib/runner.ts`), `specFor` (`lib/hostRunner.ts`), `FLAVORS` (`lib/analyzer.ts`), `familyFor` (`lib/exorcist.ts`), signatures in `lib/languages.ts`. Update the language count in README, spec and Devpost.
- New GitHub URL forms: update `parseGitHubUrl` (`lib/github.ts`), `resolveExactFile` / `findBestFile` (`app/api/github/route.ts`), Requirement 9 and `design.md` Pipeline C.
- New SSE fields: update `AgentEvent`, `buildScript`, `lib/useAgentStream.ts`, and `design.md`.

## Kiro artifacts

- Specs: three files, EARS acceptance criteria, tasks marked from real code.
- Steering: `product.md`, `tech.md`, `structure.md`. No duplicate rule files.
- Hooks: `.kiro/hooks/*.kiro.hook` JSON (`enabled`, `name`, `description`, `version`, `when`, `then`).
- `.kiro/` must stay tracked; do not add it to `.gitignore`.
