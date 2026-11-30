# NecroCode — Product and Ritual Design Rules

> Authoritative steering for what the product is and how it must look and behave.
> Spec: `#[[file:../specs/necrocode-exorcist/requirements.md]]`
> Stack and invariants: `#[[file:tech.md]]`. Layout: `#[[file:structure.md]]`.

## Mission

NecroCode is a 3D horror cyber-gothic code exorcist studio (Kiroween 2026, Costume Contest, UI/UX track).
The user pastes, uploads, or summons code from GitHub. A hybrid engine repairs it and streams
every step into a 3D Ritual Altar. The costume is horror. The engine is real.

Four stages, in order: **Corrupted Code** (`input_code`), **Spectral Scanner** (`glitch_scanner`),
**Kiro Exorcism Reasoning** (`exorcism_reasoning`), **Purified Output** (`clean_code_output`).

## Product behavior (what to preserve)

- **Hybrid engine.** The built-in deterministic engine always runs, for all 31 languages, with no key and no network. An optional BYOK model (Gemini, Groq, OpenRouter, in that order) may rewrite the file. The built-in engine re-scans any model output.
- **Spectral Diff** shows original vs purified line by line (`lib/diff.ts`, prefix/suffix trim plus LCS).
- **Exports:** `necrocode-exorcism-report.md`, `necrocode-fix.patch` (`git apply` compatible), `purified-artifact.ts`, and Copy.
- **Sandbox:** JS/TS/TSX in a Web Worker (framework and UI imports resolve to inert stubs, so they never crash the run), Python in Pyodide with a remote fallback, SQL in the browser, every other language through Wandbox, Paiza.IO, Piston, then the host toolchain.
- **Summoning:** any public GitHub repo, folder, blob, raw URL, or `raw.githubusercontent.com` file. Blob and raw URLs resolve to the exact file (branch names with `/` included) and the language is detected from the extension.
- **History:** last 10 runs in `localStorage`, one click restores.
- **Not implemented:** the `// summon kiro` easter egg (Requirement 14). Do not describe it as shipped in any doc, UI copy, or commit message.

## Zero-hallucination invariants (product-level)

1. Never invent progress, a finding, a fix, or program output. Every seal status comes from a real `AgentEvent`.
2. Report what cannot be repaired safely as unresolved. Do not guess a rewrite.
3. A fix counts as applied only when the re-scan no longer reports it.
4. Offline with no toolchain: say so (`[OFFLINE COMPILER NOT INSTALLED]`). Do not print fake stdout.
5. Never silently truncate user code. Reject it with a clear error (GitHub 413) or warn (400000-character artifact cap).
6. Docs must state only what the code does. Verify before claiming a feature.

## Gothic ritual design rules

### Palette (tokens in `tailwind.config.ts`, locked)

| Token | Hex | Role |
| --- | --- | --- |
| `void` | `#050307` | Page and WebGL clear colour (alpha 0) |
| `crimson` | `#FF003C` | Bugs, corruption aura, error seals, CTAs |
| `dried` | `#8B0000` | Dried-blood fills, ribbons |
| `umbra` | `#4A154B` | Shadowy amethyst panes |
| `brass` | `#B08D57` (light `#D9B77E`, dark `#5E4524`) | Rims, mouldings, rivets |
| `amethyst` | `#9D4EDD` | Channelling aura, active seals |
| `neon` | `#00FF66` | Purified aura, done seals |
| `bone` | `#EDE6D6` | Primary text |
| `gold` | `#E2D9C8` (dim `#A89C82`, deep `#6B5E45`) | Headings, secondary labels |
| `crypt` / `charnel` | `#070A10` / `#0B0F17` | Dock surfaces |
| `blood` / `haunt` / `spectral` / `ectoplasm` | `#EF4444` / `#9333EA` / `#06B6D4` / `#4ADE80` | Accents for toggles and buttons |

Rules: no second colour system, no electric blue `#00F0FF`, no stock imagery, no remote audio.
Icons come from `lucide-react` only. Decorative SVG is allowed.

### Typography (`app/layout.tsx`, `next/font/google`)

| Tailwind | Font | Use |
| --- | --- | --- |
| `font-brand` (alias `font-display`) | Cinzel Decorative 700/900 | Titles, panel headers, ritual trigger |
| `font-sans` | Space Grotesk 400–700 | UI text |
| `font-mono` | JetBrains Mono 400/500/700 | Code, logs, diffs, scores |

Minimum text size 12 px. Fonts use `display: "swap"`.

### Atmosphere

- Full-viewport ritual chamber (`h-[100dvh]`) with floating obsidian docks (`.glass-obsidian`, `.dock-sigil`).
- Layers: `HorrorBackdrop` canvas, vignette, `.fog-layer`, `.crimson-tendrils`, `.haunted-grid`, `.crt-overlay`, `.breathing-vignette`, `.corner-vignette`.
- Fog and CRT are user toggles. Every animation must have a `prefers-reduced-motion` off switch (already in `app/globals.css`).
- Desktop grid `lg:grid-cols-[minmax(285px,315px)_1fr_minmax(300px,335px)]`. Below 1024 px use the Spellbook / 3D Altar / Autopsy tabs.

### Aura state machine (single source: `lib/aura.ts`)

| State | Hex | Meaning |
| --- | --- | --- |
| `idle` | `#7C3AED` | Dormant |
| `crimson` | `#FF003C` | Findings present or unresolved remain |
| `purple` | `#9D4EDD` | Run active, nothing found yet |
| `green` | `#00FF66` | Complete with zero unresolved |

Never compute aura anywhere else. The relic lerps to the target, it never snaps.

### 3D Ritual Altar rules (`components/three/ExecutionGraph3D.tsx`)

- Client only: `next/dynamic` with `ssr: false`. Never evaluate R3F or drei on the server.
- Camera `[0, 0.18, 5.4]`, fov 45, `dpr [1, 1.8]` (backdrop `[1, 1.6]`), `OrbitControls` with no pan and no zoom.
- Seals are Gothic lancet windows at `(±2.75, ±1.58)`; conduits sit at `z = -0.9`; `fitGraph()` keeps the layout inside the canvas.
- The skull is procedural. Pupils follow the pointer, roar on run start (1.5 s), emerald burn on purified finish (2.4 s).
- Pre-allocate per-frame buffers and dispose geometry and materials in effects. No shadow maps. No bloom or depth-of-field passes. No external models, textures or HDRIs.
- Stage labels are DOM overlays projected from 3D anchors, `pointer-events: none`.
- Fallbacks: `supportsWebGL()`, `WebGLBoundary`, `graphMode: "2d"`, reduced motion, context loss. The page must stay fully usable in 2D.

### Audio

- BGM: `public/audio/horror-bgm.mp3`, volume 0.22, surge 0.85. SFX are synthesized oscillators. Two independent switches: Horror BGM (default on), 3D Audio FX (default off).
- No other audio files.

### Interaction contract

| Action | Result |
| --- | --- |
| Drag the altar | Orbit |
| Click a seal | Open detail popup |
| Click empty altar space | Clear selection |
| Exorcise Code | Start SSE run, `dhum` if FX on |
| Auto Demo | Load `async-memory-leak`, run, open Diff, run sandbox |
| Export | Report, patch, artifact |
