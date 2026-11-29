# 🕯️ NecroCode — Kiroween 2026 Devpost Submission

> **3D Horror AI Code Exorcist Studio** · Costume Contest (UI/UX track)
> Built and audited with **Kiro** · Next.js 15 · React Three Fiber · Tailwind CSS · Server-Sent Events

| | |
| --- | --- |
| **Tagline** | Feed the crypt a cursed snippet, watch a 3D ritual altar hunt real bugs, and take home a purified patch. |
| **Track** | Costume Contest (UI/UX) |
| **Built with** | Kiro (specs, steering, hooks), Next.js 15, React 19, TypeScript, three.js, React Three Fiber, drei, Tailwind CSS, Framer Motion, sucrase, Pyodide, Web Workers, Web Audio API, Server-Sent Events, localStorage |
| **Repository** | https://github.com/Fatimahnoman/Necro-Code |
| **Try it** | `npm install && npm run dev`, then open http://localhost:3000 |
| **Setup** | No `.env`, database, texture or 3D model. The deterministic engine works offline. Optional keys stay in your browser. |
| **License** | MIT |

---

## Inspiration

AI agents usually hide their work behind a spinner. We wanted the work to be a ritual you can
orbit, hear, and inspect: a haunted altar where each stage is a stained-glass seal, each real
finding leaves a mark, and the room turns from crimson to emerald when the code is clean.

The costume is horror. The engine underneath is real. Every seal change comes from a real
server event, and no finding, fix, or program output is ever invented.

## What it does

- **3D Ritual Altar.** Four lancet-window seals (Corrupted Code, Spectral Scanner, Kiro Exorcism
  Reasoning, Purified Output) surround a procedural demon skull on a ritual-circle altar. Drag to
  orbit, click a seal for its engine, latency and severity counts. The skull roars when a run
  starts, bats pour out of its mouth, soul chains carry particles between seals, and a finished,
  clean run ends in an emerald burn. A 2D view takes over when WebGL is missing, the user prefers
  reduced motion, or the canvas fails.
- **31-language hybrid exorcism engine.** A deterministic engine (masking tokenizer, bracket
  stacks, rule tables, edit-based fixes) understands 31 languages and runs on every request with
  no key and no network. Optionally, bring a Gemini, Groq or OpenRouter key. The model's rewrite
  is accepted only after placeholder, balance, length and escape checks, and the built-in engine
  then re-scans it. If every provider fails, the deterministic result stands.
- **Live SSE stream.** `POST /api/agent/stream` narrates the run as `event: agent` frames. The UI,
  the aura, the sound and the terminal all read the same frames.
- **Spectral Diff.** A line-by-line view of what changed, built from a prefix/suffix trim and an
  LCS table (with a 4,000,000-cell cap so a huge file cannot hang the tab).
- **Exports.** `necrocode-exorcism-report.md` (autopsy with health score), `necrocode-fix.patch`
  (a unified diff that `git apply` accepts), the purified artifact, and Copy.
- **Hybrid sandbox.** JavaScript, TypeScript and TSX run in a sealed Web Worker (5 s limit).
  Python runs in Pyodide with a remote fallback. SQL runs in an in-browser engine. Everything
  else goes through Wandbox, then Paiza.IO, then Piston, then a local toolchain. If nothing is
  reachable, the panel says `[OFFLINE COMPILER NOT INSTALLED]` instead of making up output.
- **Runtime pre-flight and Gen Test.** A signature check stops a run when the code obviously does
  not match the selected language. Gen Test builds a smoke harness and passes only on a real
  `ALL SMOKE TESTS PASSED` line.
- **Universal GitHub summoning.** Paste a repo, folder, blob, raw or `raw.githubusercontent.com`
  URL. For a repo or folder the server walks it breadth-first and picks the best source file.
  Fetches are host-pinned, size-capped (96,000 bytes, 24,000 characters), time-limited (12 s) and
  never truncate.
- **Grimoire history.** The last 10 runs, restorable in one click, stored only in the browser.
- **Horror audio.** A looping soundtrack that surges during a run, plus synthesized oscillator
  effects. The two switches are independent.

## Anti-hang and zero-hallucination design

| Guard | Value |
| --- | --- |
| JS/TS/TSX worker, Pyodide | 5 s each |
| Cloud runner request | 10 s |
| Client remote watchdog | 30 s |
| Live model provider | 8 s |
| GitHub fetch | 12 s, 2 redirects |
| Injected loop guards | break after 10000 iterations |
| Terminal buffer | 120 lines |

A fix counts as applied only if the re-scan no longer reports it. Real compile or runtime
failures are shown verbatim and stop the provider chain. Timeouts are statuses, not printed
lines.

## How We Used Kiro

NecroCode's `.kiro/` folder is committed and is the project's source of truth.

**Spec-driven development.** `.kiro/specs/necrocode-exorcist/` holds the full three-file spec.
- `requirements.md` has 14 requirements in EARS notation (`WHEN … THE SYSTEM SHALL …`,
  `WHILE …`, `IF … THEN …`) for the altar, the engine, SSE, BYOK, diff, exports, sandbox,
  pre-flight, summoning, history, audio, accessibility and Kiro artifacts.
- `design.md` documents the architecture, three data-flow pipelines, the TypeScript contracts,
  the fallback chains, an anti-hang budget and 18 correctness properties, each tied to the file
  that enforces it.
- `tasks.md` lists chronological epics. A task is `[x]` only when the code exists, and it names
  the exact files in `app/`, `components/`, `hooks/` and `lib/`.

**A full codebase audit.** We used Kiro to read the whole repository and compare it with our own
documents. The audit found places where older docs were wrong, and we fixed the docs, not the
story: the language count is 31, not 29; the analyzer covers every language, not only
JavaScript; the sandbox is a Web Worker, Pyodide, Wandbox, Paiza and Piston chain with a 5 s JS
limit; the diff is an LCS table, not Myers; and the preset result counts in the README were out
of date, so we re-measured them by running the engine. The audit also recorded gaps honestly in
`tasks.md`: the `// summon kiro` easter egg is specified but **not implemented**, a few CSS
classes are undefined, four components are unused, Pyodide is not bundled, and the routes have
no rate limiting.

**Steering.** `.kiro/steering/product.md` (mission, zero-hallucination rules, gothic palette,
typography, aura machine, 3D rules), `tech.md` (stack, quality gate, anti-hang table, sandbox and
GitHub rules) and `structure.md` (file map, module boundaries, how to add a language) keep every
future change on the same rails.

**Hooks.** Four `.kiro.hook` files keep the work honest: lint and typecheck on every TypeScript
edit; re-sync the spec when the SSE contract or aura map changes; re-check limits and the
language count when the runner, registry, GitHub or live-engine code changes; and record new
source files in the structure map and task list.

**What Kiro changed for us.** The spec made the contract between the server stream and the 3D
scene explicit, so the visuals never drift from real events. The correctness properties turned
vague promises ("no fake output") into checkable statements with file references. The audit
loop meant our README, spec, steering and this document were checked against the code before we
claimed anything.

## Challenges

- Keeping a 1,800-line WebGL scene responsive: pre-allocated per-frame buffers, capped pixel
  ratio, no shadow maps, no post-processing, disposal in effects.
- Making a model rewrite safe. Models truncate and paraphrase, so the engine rejects placeholders,
  shrinkage and unbalanced brackets and then re-verifies what it accepts.
- Running code in 31 languages without a server we own. The chain tolerates provider outages
  while still returning a real compile error when the program is at fault.
- Fetching from GitHub safely: strict URL parsing, a host allowlist, manual redirects and byte caps.

## Accomplishments

- A horror UI whose every animation is driven by real events.
- A deterministic engine that works with no key and no network, across 31 languages.
- A patch export that `git apply` accepts.
- A spec that states what is built and what is not.

## What's next

- The `// summon kiro` easter egg (Requirement 14; needs a confirmed behavior).
- Rate limiting for `/api/run` and `/api/github`, and a visible remote-run privacy notice.
- Bundle Pyodide, resolve GitHub branch names that contain `/`, persist FX settings.
- Automated tests for the correctness properties.

## Demo script (about 3 minutes)

1. **0:00** Show the studio at rest, then click **Auto Demo**. It loads the `async-memory-leak`
   artifact, runs the ritual, opens the Diff tab and runs the sandbox.
2. **0:30** Orbit the altar, click a seal, point at the aura moving from purple to crimson to green.
3. **1:00** Load **Memory Leak** and **Syntax Corruption** to show honest residual findings.
4. **1:30** Open **Export** and download the report and the `.patch`. Switch the language to
   Python and run it to show the `local` or `remote` badge and real stdout.
5. **2:00** Paste a GitHub folder URL and summon its best source file.
6. **2:30** Open `.kiro/specs/necrocode-exorcist/design.md` and `tasks.md` and show the open
   items in the last epic.

## Credits

Soundtrack `public/audio/horror-bgm.mp3`: royalty-free music from Pixabay (Pixabay Content
License). All other sounds are synthesized at runtime. Code is released under the MIT License.
