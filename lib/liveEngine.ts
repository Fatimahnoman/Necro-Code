import {
  API_SIGIL_META,
  type ApiSigilProvider,
  type ApiSigils,
  hasLiveSigils,
} from "@/lib/apiSigils";
import type { BugFinding, EngineInfo } from "@/lib/types";

const PROVIDER_TIMEOUT_MS = 8_000;
const MAX_LIVE_OUTPUT_CHARS = 160_000;

interface ProviderConfig {
  id: ApiSigilProvider;
  name: EngineInfo["name"];
  model: string;
  endpoint: string;
}

interface ProviderResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> };
  }>;
  choices?: Array<{
    message?: { content?: string | null };
  }>;
}

export interface LiveBug {
  line: number;
  severity: "critical" | "warning" | "info";
  category: string;
  message: string;
  fix: string;
}

export interface LiveExorcism {
  code: string;
  engine: EngineInfo;
  note: string;
  bugs: LiveBug[];
}

interface LiveExorcismInput {
  code: string;
  directive: string;
  findings: BugFinding[];
  sigils: ApiSigils;
  language: string;
}

function envEndpoint(provider: ApiSigilProvider, fallback: string): string {
  if (typeof process === "undefined") return fallback;
  const override = process.env[`NECROCODE_${provider.toUpperCase()}_ENDPOINT`]?.trim();
  return override || fallback;
}

function providerConfigs(): ProviderConfig[] {
  return API_SIGIL_META.map((provider) => {
    if (provider.id === "gemini") {
      return {
        id: "gemini",
        name: "Gemini",
        model: provider.model,
        endpoint: envEndpoint(
          "gemini",
          `https://generativelanguage.googleapis.com/v1beta/models/${provider.model}:generateContent`,
        ),
      };
    }
    if (provider.id === "groq") {
      return {
        id: "groq",
        name: "Groq",
        model: provider.model,
        endpoint: envEndpoint("groq", "https://api.groq.com/openai/v1/chat/completions"),
      };
    }
    return {
      id: "openrouter",
      name: "OpenRouter",
      model: provider.model,
      endpoint: envEndpoint("openrouter", "https://openrouter.ai/api/v1/chat/completions"),
    };
  });
}

function buildSystemPrompt(): string {
  return [
    "You are NecroCode, an expert code exorcist and senior software engineer.",
    "Perform a thorough static AND semantic audit of the ENTIRE supplied file, regardless of its length or language.",
    "Fix ALL syntax, runtime, security, memory, type and logic bugs. Preserve intended behaviour.",
    "You are given a mechanically repaired baseline. Its existing repairs are LOCKED: never revert or reword them.",
    "CRITICAL: never turn an assignment-in-condition into an equality check. `if (x = y)` must become `if ((x = y))` — wrapping preserves runtime truthiness; `if (x === y)` changes behaviour.",
    "Preserve every print/output statement and its literal text unless the directive explicitly asks to change it.",
    "Preserve inline exorcism comments already present in the baseline.",
    "Preserve the declared ARTIFACT LANGUAGE and file type unless the ritual directive explicitly asks for a conversion.",
    "Honor the ritual directive in addition to bug fixing.",
    "Return the COMPLETE untruncated purified file: first line through last line, every line present.",
    "NEVER emit placeholders such as `// ... rest of code ...`, `...`, `omitted`, `truncated`, or `same as above`.",
    "Keep at least as many meaningful lines as the input unless the directive explicitly asks to shorten it.",
    "Keep the artifact self-contained; do not execute browser or Node APIs.",
    "",
    "Respond with ONE valid JSON object and nothing else — no markdown fences, no prose:",
    '{"code":"<complete corrected source>","bugs":[{"line":12,"severity":"critical","category":"logic","message":"off-by-one bound","fix":"use i < arr.length"}]}',
    "Every bug you fixed must appear in `bugs` with its original line number, severity (critical|warning|info), category, message and the exact fix applied.",
    "Do not put JSON inside the code string; the code string must be raw source text.",
    "Never escape keywords: write `def`, `return`, `let` — never `\\def`, `\\return`, `\\let`.",
  ].join("\n");
}

function buildUserPrompt(input: LiveExorcismInput): string {
  const findings =
    input.findings.length > 0
      ? input.findings
          .slice(0, 40)
          .map(
            (bug) =>
              `- L${bug.line} [${bug.severity}] ${bug.title}: ${bug.message} Hint: ${bug.hint}`,
          )
          .join("\n")
      : "None detected by the builtin scanner.";

  return [
    "ARTIFACT LANGUAGE:",
    input.language,
    "",
    "RITUAL DIRECTIVE (optional, honor it):",
    input.directive || "No custom directive. Apply all safe bug fixes and refactors.",
    "",
    "STATIC FINDINGS FROM THE BUILTIN SCANNER:",
    findings,
    "",
    "MECHANICALLY REPAIRED BASELINE (LOCKED — do not revert its fixes):",
    input.code,
  ].join("\n");
}

function extractCode(raw: string): string {
  const normalized = raw.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "").trim();
  const fenced = normalized.match(/```[^\n]*\n([\s\S]*?)```/);
  return (fenced?.[1] ?? normalized).trim();
}

/** Accept the structured JSON contract; fall back to legacy raw-source replies. */
function parseLiveResponse(raw: string): { code: string; bugs: LiveBug[] } {
  const normalized = raw.replace(/\r\n?/g, "\n").replace(/^\uFEFF/, "").trim();
  const fenced = normalized.match(/```(?:json)?[^\n]*\n([\s\S]*?)```/)?.[1] ?? normalized;

  try {
    const parsed = JSON.parse(fenced) as Record<string, unknown>;
    const source = typeof parsed.code === "string"
      ? parsed.code
      : typeof parsed.source === "string" ? parsed.source : "";
    if (source.length > 0) {
      const bugs: LiveBug[] = Array.isArray(parsed.bugs)
        ? parsed.bugs.flatMap((item): LiveBug[] => {
            if (!item || typeof item !== "object") return [];
            const bug = item as Record<string, unknown>;
            const line = typeof bug.line === "number" && Number.isFinite(bug.line)
              ? Math.max(1, Math.floor(bug.line)) : 1;
            const severity =
              bug.severity === "critical" || bug.severity === "info" ? bug.severity : "warning";
            return [{
              line,
              severity,
              category: typeof bug.category === "string" && bug.category.trim()
                ? bug.category.trim().slice(0, 80) : "logic",
              message: typeof bug.message === "string" && bug.message.trim()
                ? bug.message.trim().slice(0, 600) : "The live engine repaired this defect.",
              fix: typeof bug.fix === "string" && bug.fix.trim()
                ? bug.fix.trim().slice(0, 600) : "Applied the live engine's full-file rewrite.",
            }];
          })
        : [];
      return { code: extractCode(source), bugs };
    }
  } catch {
    // A provider that ignored the JSON contract may still have sent raw code.
  }

  return { code: extractCode(raw), bugs: [] };
}

const STRAY_KEYWORD_ESCAPE =
  /\\(?:def|class|if|elif|else|for|while|return|import|from|async|await|let|const|var|function|fn|func|package|public|private|int|float|double|void|echo|print)\b/;

function usableCode(code: string): boolean {
  if (code.length === 0 || code.length > MAX_LIVE_OUTPUT_CHARS) return false;
  // A malformed JSON reply can leave `\def`, `\return`, etc. in the source.
  if (STRAY_KEYWORD_ESCAPE.test(code)) return false;
  if (code.includes("\u0000")) return false;
  // Reject prose-only replies from a model that ignored the output contract.
  if (!/[;{}()=]/.test(code) && code.split("\n").length < 3) return false;
  return true;
}

export interface LiveRewriteCheck {
  ok: boolean;
  reason: string;
  originalLines: number;
  candidateLines: number;
}

const PLACEHOLDER = /(?:\/\/|#|--|\/\*)\s*\.{3,}|rest of (?:the )?code|remaining (?:code|lines)|omitted for brevity|(?:was )?truncated|same as above/i;

function meaningfulLines(code: string): number {
  return code.split("\n").filter((line) => line.trim().length > 0).length;
}

/** Lines already repaired by the deterministic engine are locked. */
function missingLockedLines(original: string, baseline: string, candidate: string): string[] {
  const before = original.replace(/\r\n?/g, "\n").split("\n");
  const locked = baseline.replace(/\r\n?/g, "\n").split("\n");
  const normalize = (line: string) => line.trim().replace(/\s+/g, " ");
  const present = new Set(candidate.replace(/\r\n?/g, "\n").split("\n").map(normalize));
  const missing: string[] = [];
  for (let index = 0; index < locked.length; index += 1) {
    if (before[index] === locked[index]) continue;
    const line = normalize(locked[index]);
    if (line.length > 0 && !present.has(line)) missing.push(line);
  }
  return missing;
}

/**
 * Large artifacts are where live providers most often truncate. Reject any
 * rewrite that drops lines, carries a placeholder, reverts a locked repair,
 * or has unbalanced braces; the caller then falls back to the deterministic
 * full-file engine.
 */
export function validateFullRewrite(
  original: string,
  candidate: string,
  language: string,
  baseline?: string,
): LiveRewriteCheck {
  const source = original.replace(/\r\n?/g, "\n");
  const rewritten = candidate.replace(/\r\n?/g, "\n");
  const originalLines = meaningfulLines(source);
  const candidateLines = meaningfulLines(rewritten);

  if (rewritten.trim().length === 0) {
    return { ok: false, reason: "the live engine returned an empty artifact", originalLines, candidateLines };
  }
  if (PLACEHOLDER.test(rewritten)) {
    return { ok: false, reason: "the live engine emitted an ellipsis/placeholder", originalLines, candidateLines };
  }
  if (candidateLines < originalLines) {
    return {
      ok: false,
      reason: `the live rewrite dropped ${originalLines - candidateLines} meaningful lines`,
      originalLines,
      candidateLines,
    };
  }

  if (baseline) {
    const missing = missingLockedLines(source, baseline, rewritten);
    if (missing.length > 0) {
      return {
        ok: false,
        reason: `the live rewrite reverted a locked repair: ${missing[0].slice(0, 120)}`,
        originalLines,
        candidateLines,
      };
    }
  }

  if (
    ["javascript", "typescript", "tsx", "c", "cpp", "java", "csharp", "go", "rust", "php", "kotlin", "swift", "scala"].includes(
      language,
    )
  ) {
    const stripped = rewritten.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
    let balance = 0;
    let parens = 0;
    for (const char of stripped) {
      if (char === "{") balance += 1;
      else if (char === "}") balance -= 1;
      else if (char === "(") parens += 1;
      else if (char === ")") parens -= 1;
      if (balance < 0 || parens < 0) break;
    }
    if (balance !== 0 || parens !== 0) {
      return {
        ok: false,
        reason: "the live rewrite has unbalanced braces/parentheses (truncated output)",
        originalLines,
        candidateLines,
      };
    }
  }

  return { ok: true, reason: "", originalLines, candidateLines };
}

async function requestProvider(
  provider: ProviderConfig,
  key: string,
  system: string,
  user: string,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROVIDER_TIMEOUT_MS);

  try {
    const isGemini = provider.id === "gemini";
    const response = await fetch(provider.endpoint, {
      method: "POST",
      headers: isGemini
        ? {
            "Content-Type": "application/json",
            "x-goog-api-key": key,
          }
        : {
            "Content-Type": "application/json",
            Authorization: `Bearer ${key}`,
          },
      body: JSON.stringify(
        isGemini
          ? {
              systemInstruction: { parts: [{ text: system }] },
              contents: [{ role: "user", parts: [{ text: user }] }],
              generationConfig: {
                temperature: 0.1,
                maxOutputTokens: 16384,
              },
            }
          : {
              model: provider.model,
              messages: [
                { role: "system", content: system },
                { role: "user", content: user },
              ],
              temperature: 0.1,
              max_tokens: 16384,
              stream: false,
            },
      ),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!response.ok) return null;

    const data = (await response.json()) as ProviderResponse;
    if (isGemini) {
      return (
        data.candidates?.[0]?.content?.parts
          ?.map((part) => part.text ?? "")
          .join("") ?? null
      );
    }

    return data.choices?.[0]?.message?.content ?? null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Attempts every configured BYOK provider in order. Any provider that fails,
 * times out, or returns unusable output yields to the next; if all fail the
 * caller falls back to the deterministic builtin safety net.
 */
export async function tryLiveExorcism(
  input: LiveExorcismInput,
): Promise<LiveExorcism | null> {
  if (!hasLiveSigils(input.sigils)) return null;

  const system = buildSystemPrompt();
  const user = buildUserPrompt(input);

  for (const provider of providerConfigs()) {
    const key = input.sigils[provider.id].trim();
    if (key.length === 0) continue;

    const raw = await requestProvider(provider, key, system, user);
    if (!raw) continue;

    const parsed = parseLiveResponse(raw);
    const code = parsed.code;
    if (!usableCode(code)) continue;

    const check = validateFullRewrite(input.code, code, input.language);
    if (!check.ok) {
      // Try the next provider; the route always has the builtin engine as a
      // full-file safety net if every provider is unusable.
      continue;
    }

    return {
      code,
      engine: { name: provider.name, model: provider.model },
      note: `${provider.name} (${provider.model}) rewrote all ${check.candidateLines} meaningful lines; the builtin engine re-verified the result.`,
      bugs: parsed.bugs,
    };
  }

  return null;
}
