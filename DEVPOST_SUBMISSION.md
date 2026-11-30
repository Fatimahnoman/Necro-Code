# 🕯️ NecroCode — Kiroween 2026 Devpost Submission

**3D Horror AI Code Exorcist Studio · Costume Contest (UI/UX Track)**  
*Built with Kiro · Next.js 15 · React Three Fiber · Tailwind CSS · Server-Sent Events*

- **Tagline:** Feed the crypt a cursed snippet, watch a 3D ritual altar hunt real bugs, and take home a purified patch.
- **Track:** Costume Contest (UI/UX)
- **Built with:** Kiro (specs, steering, hooks), Next.js 15, React 19, TypeScript, three.js, React Three Fiber, drei, Tailwind CSS, Framer Motion, sucrase, Pyodide, Web Workers, Web Audio API, Server-Sent Events, localStorage
- **Repository:** https://github.com/Fatimahnoman/Necro-Code
- **Live Demo:** https://necro-code-horror.vercel.app
- **Try it locally:** `npm install && npm run dev`, then open `http://localhost:3000`
- **Setup:** No `.env`, database, texture, or 3D model required. The deterministic engine works offline; optional API keys stay strictly in your browser.
- **License:** MIT

---

## Inspiration
AI agents usually hide their work behind a spinner. We wanted the work to be a ritual you can orbit, hear, and inspect: a haunted altar where each stage is a stained-glass seal, each real finding leaves a mark, and the room turns from crimson to emerald when the code is clean.

The costume is horror. The engine underneath is real. Every seal change comes from a real server event, and no finding, fix, or program output is ever invented.

## What it does
- **3D Ritual Altar:** Four lancet-window seals (*Corrupted Code*, *Spectral Scanner*, *Kiro Exorcism Reasoning*, *Purified Output*) surround a procedural demon skull on a ritual-circle altar. Drag to orbit, click a seal for its engine, latency, and severity counts. The skull roars when a run starts, bats pour out of its mouth, soul chains carry particles between seals, and a finished, clean run ends in an emerald burn. A 2D view takes over automatically when WebGL is missing, the user prefers reduced motion, or the canvas fails.
- **31-language hybrid exorcism engine:** A deterministic engine (masking tokenizer, bracket stacks, rule tables, edit-based fixes) understands 31 languages and runs on every request with no key and no network. Optionally, bring a Gemini, Groq, or OpenRouter key—the model's rewrite is accepted only after placeholder, balance, length, and escape checks, and the built-in engine then re-scans it. If every provider fails, the deterministic result stands.
- **Live SSE stream:** `POST /api/agent/stream` narrates the run as `event: agent` frames. The UI, aura, soundscape, and terminal all read the same frames.
- **Spectral Diff:** A line-by-line view of what changed, built from a prefix/suffix trim and an LCS table (with a 4,000,000-cell cap so large files cannot hang the tab).
- **Exports:** One-click downloads for `necrocode-exorcism-report.md` (autopsy with health score), `necrocode-fix.patch` (a unified diff that `git apply` accepts), the full purified artifact, and Copy.
- **Hybrid sandbox:** JavaScript, TypeScript, and TSX run in a sealed Web Worker (5 s limit). Python runs in Pyodide with a remote fallback. SQL runs in an in-browser engine. Everything else routes through Wandbox, then Paiza.IO, then Piston, then a local toolchain. If nothing is reachable, the panel displays `[OFFLINE COMPILER NOT INSTALLED]` instead of inventing output.
- **Runtime pre-flight and Gen Test:** A signature check stops a run when the code does not match the selected runtime. Gen Test builds a smoke harness and passes only on a real `ALL SMOKE TESTS PASSED` line.
- **Universal GitHub summoning:** Paste a repo, folder, blob, raw, or `raw.githubusercontent.com` URL. For a repo or folder, the server walks it breadth-first and picks the best source file. Fetches are host-pinned, size-capped (96,000 bytes, 24,000 characters), time-limited (12 s), and never truncate.
- **Grimoire history:** The last 10 runs, restorable in one click, stored only in the browser.
- **Horror audio:** A looping soundtrack that surges during an active run, plus synthesized Web Audio oscillator effects. The two switches are completely independent.

## Anti-hang and zero-hallucination design

| Guard | Value |
| :--- | :--- |
| JS/TS/TSX worker, Pyodide | 5 s each |
| Cloud runner request | 10 s |
| Client remote watchdog | 30 s |
| Live model provider | 8 s |
| GitHub fetch | 12 s, max 2 redirects |
| Injected loop guards | Break after 10,000 iterations |
| Terminal buffer | 120 lines |

A fix counts as applied only if the re-scan no longer reports it. Real compile or runtime failures are shown verbatim and stop the provider chain. Timeouts surface as explicit statuses, never fabricated output.

## How We Used Kiro
NecroCode's `.kiro/` folder is committed and serves as the project's source of truth:

- **Spec-driven development (`.kiro/specs/necrocode-exorcist/`):**
  - `requirements.md` defines 14 requirements in formal **EARS notation** (`WHEN … THE SYSTEM SHALL …`, `WHILE … THE SYSTEM SHALL …`, `IF … THEN …`) covering the 3D altar, 31-language engine, SSE streaming, BYOK safety, Spectral Diff, exports, hybrid sandbox, runtime pre-flight, GitHub summoning, history, audio, accessibility, and Kiro artifacts.
  - `design.md` documents the architecture, three data-flow pipelines, TypeScript contracts, fallback chains, anti-hang budget, and **18 correctness properties**, each tied directly to the file that enforces it.
  - `tasks.md` tracks chronological epics—marked `[x]` only where implemented code exists with exact file references across `app/`, `components/`, `hooks/`, and `lib/`, alongside open backlog items.
- **Spec-to-code verification:** We used Kiro throughout development to verify every spec, steering rule, and documentation file against real measurements—confirming all 31 supported languages, exact preset diagnostic counts, LCS diff bounds, and the 5-second worker kill-switch.
- **Steering docs (`.kiro/steering/`):** `product.md` (mission, zero-hallucination rules, gothic palette, typography, aura machine, 3D altar rules), `tech.md` (stack, quality gate, anti-hang table, sandbox and GitHub rules), and `structure.md` (file map, module boundaries, how to add a runtime) kept every implementation aligned.
- **Agent hooks (`.kiro/hooks/`):** Four `.kiro.hook` files automate quality and spec sync: running `lint` and `tsc` on every TypeScript edit; re-syncing the spec when the SSE contract or aura map changes; re-checking limits and the language count when the runner, registry, GitHub, or live-engine code changes; and recording new source files in `structure.md` and `tasks.md`.
- **What Kiro changed for us:** The spec made the contract between the server stream and the 3D scene explicit so the visuals never drift from real events, while the 18 correctness properties turned high-level promises ("no fake output") into verifiable invariants mapped to code.

## Challenges we ran into
- **Keeping a 1,800-line WebGL scene responsive:** Solved with pre-allocated per-frame buffers, capped pixel ratios, no shadow maps, no post-processing overhead, and explicit resource disposal in effects.
- **Making LLM rewrites safe:** Models can truncate or paraphrase code, so our validation pipeline rejects placeholders, line shrinkage, and unbalanced brackets before re-scanning accepted output with the deterministic engine.
- **Running code in 31 languages reliably:** Built a sequential provider fallback chain (`Wandbox → Paiza.IO → Piston → host`) that tolerates provider outages while still returning real compiler errors verbatim when the program is at fault.
- **Fetching from GitHub safely:** Enforced strict URL parsing, a host allowlist, manual redirect caps, and byte/character limits.

## Accomplishments that we're proud of
- A gothic 3D horror UI whose every animation, seal, and sound is driven by real server events.
- A deterministic analysis engine that works offline with no key and no network across 31 languages.
- A unified `.patch` export that applies cleanly with `git apply`.
- Complete Kiro spec-driven traceability linking EARS requirements, 18 correctness properties, steering docs, and agent hooks directly to code.

## What's next
- Implementing the `// summon kiro` easter egg (Requirement 14).
- Adding rate limiting for `/api/run` and `/api/github` along with an inline remote-run privacy notice.
- Bundling Pyodide locally, supporting GitHub branch names containing `/`, and persisting FX settings.
- Adding automated property-based tests for the 18 correctness properties.

## Demo script (2 minutes 45 seconds)
1. **0:00 – 0:30:** Show the live studio at rest (`https://necro-code-horror.vercel.app`), then click **Auto Demo** to load the `async-memory-leak` artifact, run the ritual, open the Diff tab, and run the sandbox.
2. **0:30 – 1:00:** Orbit the 3D altar, click a seal to inspect its metrics, and highlight the relic aura shifting from purple to crimson to neon green.
3. **1:00 – 1:30:** Load *Memory Leak* and *Syntax Corruption* presets to demonstrate honest residual findings when an automatic fix would be unsafe.
4. **1:30 – 2:00:** Open **Export** to download the `.md` report and `.patch` diff, then switch the runtime to **Python 3** and run it in the sandbox to show real stdout.
5. **2:00 – 2:20:** Paste a GitHub URL in the **GitHub** summoner modal and fetch its source file directly into the editor.
6. **2:20 – 2:45:** Open `.kiro/specs/necrocode-exorcist/` (`requirements.md`, `design.md`, `tasks.md`), `.kiro/steering/`, and `.kiro/hooks/` in Kiro IDE to showcase the spec-driven workflow.

## Credits
- Soundtrack `public/audio/horror-bgm.mp3`: royalty-free music from Pixabay (*Pixabay Content License*).
- All other sound effects are synthesized at runtime via the Web Audio API.
- Released under the MIT License.
