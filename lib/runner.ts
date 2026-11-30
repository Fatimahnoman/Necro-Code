import {
  findLanguage,
  isLanguageId,
  type LanguageId,
  type RunnerLanguage,
} from "@/lib/languages";

/**
 * Real remote execution bridge: Wandbox → Paiza.IO → Piston.
 * No output is ever invented; every line comes from a real runner.
 */

const API_BASE = (process.env.PAIZA_API_BASE ?? "https://api.paiza.io").replace(/\/+$/, "");
const API_KEY = process.env.PAIZA_API_KEY ?? "guest";
const WANDBOX_BASE = (process.env.WANDBOX_API_BASE ?? "https://wandbox.org").replace(/\/+$/, "");
const PISTON_BASE = (process.env.PISTON_API_BASE ?? "https://emkc.org/api/v2/piston").replace(/\/+$/, "");
const MAX_CODE_CHARS = 24_000;
const MAX_OUTPUT_CHARS = 24_000;
// Every cloud provider request has a hard 10s timeout. Wandbox may retry once
// on an infrastructure-only OCI scheduler error, still with a 10s budget each.
const RUN_DEADLINE_MS = 10_000;
const POLL_INTERVAL_MS = 450;
/** Piston requires a concrete runtime version; "*" selects its current one. */
const PISTON_VERSION = "*";
const USER_AGENT = "NecroCode/1.0 (cloud compiler bridge)";

export type RemoteRunStatus = "success" | "error" | "timeout";
export type RunnerTransport = "paiza" | "wandbox" | "piston" | "local" | "none";

export interface RemoteRunResult {
  ok: boolean;
  status: RemoteRunStatus;
  language: LanguageId;
  languageLabel: string;
  stdout: string;
  stderr: string;
  build: string;
  exitCode: string | null;
  duration: string | null;
  memory: string | null;
  message?: string;
  transport?: RunnerTransport;
  ran?: boolean;
  networkError?: boolean;
}

interface PaizaCreate { id?: string; status?: string; error?: string }
interface PaizaDetails {
  status?: string; result?: string | null; stdout?: string | null; stderr?: string | null;
  build_stdout?: string | null; build_stderr?: string | null; compile_output?: string | null;
  exit_code?: string | null; time?: string | null; memory?: string | null; error?: string;
}
interface PistonOutput { stdout?: string | null; stderr?: string | null; output?: string | null; code?: number | null; signal?: string | null }
interface PistonPayload { run?: PistonOutput; compile?: PistonOutput; language?: string; version?: string; error?: string }
interface PistonSpec { language: string; filename: string }
interface WandboxPayload {
  status?: string | null;
  signal?: string | null;
  compiler_output?: string | null;
  compiler_error?: string | null;
  compiler_message?: string | null;
  program_output?: string | null;
  program_error?: string | null;
  program_message?: string | null;
  error?: string | null;
}
/**
 * Working Wandbox compiler ids, verified live against /api/list.json. The
 * friendly aliases from older docs (openjdk-head, go-head, rust-head, …) are
 * no longer published, so the current concrete names are used directly. No
 * catalogue request is made here — the compile call gets the full 10s budget.
 */
const WANDBOX_COMPILERS: Partial<Record<LanguageId, string>> = {
  javascript: "nodejs-20.17.0",
  typescript: "typescript-5.6.2",
  tsx: "typescript-5.6.2",
  python: "cpython-head",
  java: "openjdk-jdk-22+36",
  c: "gcc-head-c",
  cpp: "gcc-head",
  csharp: "dotnetcore-8.0.402",
  go: "go-1.27.4",
  rust: "rust-1.100.0",
  ruby: "ruby-4.0.2",
  php: "php-8.3.12",
  bash: "bash",
  sql: "sqlite-3.46.1",
};

const WANDBOX_OPTIONS: Partial<Record<LanguageId, string>> = {
  c: "warning,gnu11",
  cpp: "warning,gnu++1y",
};

const PISTON_LANGUAGES: Partial<Record<LanguageId, PistonSpec>> = {
  javascript: { language: "javascript", filename: "main.js" },
  typescript: { language: "typescript", filename: "main.ts" },
  tsx: { language: "typescript", filename: "main.ts" },
  python: { language: "python", filename: "main.py" },
  java: { language: "java", filename: "Main.java" },
  c: { language: "c", filename: "main.c" },
  cpp: { language: "c++", filename: "main.cpp" },
  csharp: { language: "csharp", filename: "Main.cs" },
  go: { language: "go", filename: "main.go" },
  rust: { language: "rust", filename: "main.rs" },
  ruby: { language: "ruby", filename: "main.rb" },
  php: { language: "php", filename: "main.php" },
  kotlin: { language: "kotlin", filename: "Main.kt" },
  swift: { language: "swift", filename: "main.swift" },
  scala: { language: "scala", filename: "Main.scala" },
  haskell: { language: "haskell", filename: "main.hs" },
  elixir: { language: "elixir", filename: "main.exs" },
  fsharp: { language: "fsi", filename: "main.fsx" },
  d: { language: "d", filename: "main.d" },
  perl: { language: "perl", filename: "main.pl" },
  r: { language: "rscript", filename: "main.r" },
  bash: { language: "bash", filename: "main.sh" },
  scheme: { language: "scheme", filename: "main.scm" },
  commonlisp: { language: "lisp", filename: "main.lisp" },
  objectivec: { language: "objective-c", filename: "main.m" },
  sql: { language: "sqlite3", filename: "main.sql" },
  vb: { language: "basic.net", filename: "Main.vb" },
  cobol: { language: "cobol", filename: "main.cob" },
  coffeescript: { language: "coffeescript", filename: "main.coffee" },
  lua: { language: "lua", filename: "main.lua" },
  powershell: { language: "powershell", filename: "main.ps1" },
};

interface PistonRuntime {
  language?: string;
  version?: string;
}

let pistonRuntimeCache: Promise<Map<string, string>> | null = null;

/** Live Piston runtime catalogue, cached per process. Failures fall back to "*". */
function pistonRuntimes(): Promise<Map<string, string>> {
  if (!pistonRuntimeCache) {
    pistonRuntimeCache = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), RUN_DEADLINE_MS);
      try {
        const response = await fetch(PISTON_BASE + "/runtimes", {
          headers: { "User-Agent": USER_AGENT },
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) return new Map<string, string>();
        const list = (await response.json()) as PistonRuntime[];
        const versions = new Map<string, string>();
        for (const runtime of list) {
          if (runtime.language && runtime.version && !versions.has(runtime.language)) {
            versions.set(runtime.language, runtime.version);
          }
        }
        return versions;
      } catch {
        return new Map<string, string>();
      } finally {
        clearTimeout(timer);
      }
    })();
  }
  return pistonRuntimeCache;
}

async function pistonVersionFor(language: string): Promise<string> {
  const versions = await pistonRuntimes();
  return versions.get(language) ?? PISTON_VERSION;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function clamp(value: string | null | undefined): string {
  if (!value) return "";
  const text = value.replace(/\r\n?/g, "\n");
  if (text.length <= MAX_OUTPUT_CHARS) return text;
  return text.slice(0, MAX_OUTPUT_CHARS) + "\n… [output truncated by NecroCode]";
}

/**
 * True only for genuine connectivity failures. DNS failures, refused routes
 * and unreachable hosts qualify; aborts, timeouts, 401s and 429s do NOT.
 */
export function isOfflineError(error: unknown): boolean {
  let current = error as { name?: string; code?: unknown; message?: string; cause?: unknown } | null;
  const seen = new Set<unknown>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const text = `${current.name ?? ""} ${String(current.code ?? "")} ${current.message ?? ""}`;
    if (/ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|ECONNREFUSED|ECONNRESET|EPIPE|fetch failed|network is unreachable|no route to host/i.test(text)) {
      return true;
    }
    current = (current.cause ?? null) as typeof current;
  }
  return false;
}

/** Kept for callers that want "network-ish" including timeouts. */
export function isNetworkError(error: unknown): boolean {
  if (isOfflineError(error)) return true;
  return error instanceof Error && /AbortError|TimeoutError/i.test(error.name);
}

function resolveLanguage(raw: string): { language: RunnerLanguage; valid: boolean } {
  if (!isLanguageId(raw)) return { language: findLanguage("javascript"), valid: false };
  return { language: findLanguage(raw), valid: true };
}

function base(language: RunnerLanguage, transport: RunnerTransport): RemoteRunResult {
  return {
    ok: false, status: "error", language: language.id, languageLabel: language.label,
    stdout: "", stderr: "", build: "", exitCode: null, duration: null, memory: null,
    transport, ran: false, networkError: false,
  };
}

function fail(
  language: RunnerLanguage,
  message: string,
  status: RemoteRunStatus = "error",
  transport: RunnerTransport = "paiza",
  networkError = false,
): RemoteRunResult {
  return { ...base(language, transport), status, message, networkError };
}

function normalizePaiza(language: RunnerLanguage, details: PaizaDetails): RemoteRunResult {
  // Paiza reports compiler diagnostics under either key depending on runner
  // version. Keep them verbatim and in order — never prefix or paraphrase.
  const build = clamp(
    [details.compile_output, details.build_stdout, details.build_stderr]
      .filter(Boolean)
      .join("\n"),
  );
  const stdout = clamp(details.stdout);
  const stderr = clamp(details.stderr);
  const result = details.result ?? "";

  if (details.error) {
    return { ...fail(language, details.error, "error", "paiza"), build, stdout, stderr };
  }

  const timedOut = result === "timeout";
  const succeeded = result === "success" && !timedOut;
  const ran = Boolean(result && result !== "InternalError");

  return {
    ok: succeeded,
    status: timedOut ? "timeout" : succeeded ? "success" : "error",
    language: language.id,
    languageLabel: language.label,
    stdout, stderr, build,
    exitCode: details.exit_code ?? (ran ? "0" : null),
    duration: details.time ?? null,
    memory: details.memory ?? null,
    transport: "paiza",
    ran,
    networkError: false,
    message: timedOut ? "The remote runner hit its execution limit before the artifact finished." : undefined,
  };
}

export async function executePaiza(rawLanguage: string, rawCode: string): Promise<RemoteRunResult> {
  const { language, valid } = resolveLanguage(rawLanguage);
  if (!valid) return fail(language, "Unknown sandbox language: " + rawLanguage);
  if (!rawCode.trim()) return fail(language, "The sandbox received an empty artifact.");

  const code = rawCode.length > MAX_CODE_CHARS ? rawCode.slice(0, MAX_CODE_CHARS) : rawCode;
  const controller = new AbortController();
  const deadline = Date.now() + RUN_DEADLINE_MS;
  const timer = setTimeout(() => controller.abort(), RUN_DEADLINE_MS);

  try {
    const createdResponse = await fetch(API_BASE + "/runners/create", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify({ source_code: code, language: language.paiza, api_key: API_KEY, input: "" }),
      cache: "no-store",
      signal: controller.signal,
    });
    const created = (await createdResponse.json().catch(() => ({}))) as PaizaCreate;

    if (!createdResponse.ok || !created.id) {
      return fail(
        language,
        created.error ?? "Paiza.IO rejected the artifact (HTTP " + createdResponse.status + ").",
        "error", "paiza", false,
      );
    }

    while (Date.now() < deadline) {
      await wait(POLL_INTERVAL_MS);
      const detailsResponse = await fetch(
        API_BASE + "/runners/get_details?id=" + encodeURIComponent(created.id) + "&api_key=" + encodeURIComponent(API_KEY),
        { headers: { "User-Agent": USER_AGENT }, cache: "no-store", signal: controller.signal },
      );
      const details = (await detailsResponse.json().catch(() => ({}))) as PaizaDetails;
      if (!detailsResponse.ok) {
        return fail(
          language,
          details.error ?? "Paiza.IO lost the artifact (HTTP " + detailsResponse.status + ").",
          "error", "paiza", false,
        );
      }
      if (details.status === "running") continue;
      return normalizePaiza(language, details);
    }

    return fail(language, "Paiza.IO did not answer before the 10-second deadline.", "timeout", "paiza", false);
  } catch (error) {
    const offline = isOfflineError(error);
    const timedOut = error instanceof Error && error.name === "AbortError";
    const message = offline
      ? "Paiza.IO could not be reached (offline or network error)."
      : timedOut
        ? "Paiza.IO timed out before an artifact could be compiled."
        : error instanceof Error ? error.message : "Paiza.IO could not be reached.";
    return fail(language, message, timedOut ? "timeout" : "error", "paiza", offline);
  } finally {
    clearTimeout(timer);
  }
}

export const executeRemote = executePaiza;

export async function executePiston(rawLanguage: string, rawCode: string): Promise<RemoteRunResult> {
  const { language, valid } = resolveLanguage(rawLanguage);
  if (!valid) return fail(language, "Unknown sandbox language: " + rawLanguage, "error", "piston");

  const spec = PISTON_LANGUAGES[language.id];
  const runtime = language.piston ?? spec?.language;
  const filename = spec?.filename ?? "main.txt";
  if (!runtime) return fail(language, "Piston does not provide a " + language.label + " runtime.", "error", "piston");
  if (!rawCode.trim()) return fail(language, "The sandbox received an empty artifact.", "error", "piston");

  const code = rawCode.length > MAX_CODE_CHARS ? rawCode.slice(0, MAX_CODE_CHARS) : rawCode;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RUN_DEADLINE_MS);

  try {
    const response = await fetch(PISTON_BASE + "/execute", {
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
      body: JSON.stringify({
        language: runtime,
        version: await pistonVersionFor(runtime),
        files: [{ name: filename, content: code }],
        stdin: "",
        run_timeout: 5_000,
        compile_timeout: 6_000,
        output_max_size: MAX_OUTPUT_CHARS,
      }),
      cache: "no-store",
      signal: controller.signal,
    });
    const payload = (await response.json().catch(() => ({}))) as PistonPayload;

    if (!response.ok) {
      return fail(
        language,
        payload.error ?? "Piston rejected the artifact (HTTP " + response.status + ").",
        "error", "piston", false,
      );
    }
    if (!payload.run) {
      return fail(language, payload.error ?? "Piston returned no execution result.", "error", "piston");
    }

    const run = payload.run;
    const compile = payload.compile ?? {};
    const compileCode = typeof compile.code === "number" ? compile.code : 0;
    const runCode = typeof run.code === "number" ? run.code : run.signal ? 1 : 0;
    const exitCode = compileCode !== 0 ? compileCode : runCode;
    const timedOut = /timeout/i.test(run.signal ?? "");
    const ok = exitCode === 0 && !payload.error && !timedOut;

    return {
      ok,
      status: timedOut ? "timeout" : ok ? "success" : "error",
      language: language.id,
      languageLabel: language.label,
      stdout: clamp(run.stdout ?? run.output ?? ""),
      stderr: clamp(run.stderr ?? ""),
      build: clamp([compile.stdout, compile.stderr, compile.output].filter(Boolean).join("\n")),
      exitCode: String(exitCode),
      duration: null,
      memory: null,
      transport: "piston",
      ran: true,
      networkError: false,
      message: payload.error,
    };
  } catch (error) {
    const offline = isOfflineError(error);
    const timedOut = error instanceof Error && error.name === "AbortError";
    const message = offline
      ? "Piston could not be reached (offline or network error)."
      : timedOut
        ? "Piston timed out before an artifact could be compiled."
        : error instanceof Error ? error.message : "Piston could not be reached.";
    return fail(language, message, timedOut ? "timeout" : "error", "piston", offline);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Wandbox is a no-key cloud compiler that currently accepts C/C++, Java, Go,
 * Rust, Python, Ruby, PHP, Bash and SQLite. It fills the gap when Paiza is
 * rate-limited and Piston's public endpoint is whitelist-only.
 */
/** Wandbox compiles Java as `prog.java`; keep the user's class and add a shim. */
function wandboxJavaSource(code: string): string {
  const withoutPackage = code.replace(/^\s*package\s+[^;]+;\s*/m, "");
  const declared = /\b(?:public\s+)?class\s+([A-Za-z_$][\w$]*)/.exec(withoutPackage);
  if (!declared) return withoutPackage;
  const className = declared[1];
  const source = withoutPackage.replace(/\bpublic\s+(class\s+[A-Za-z_$][\w$]*)/, "$1");
  if (className === "prog") return source;
  return `${source.trimEnd()}\n\npublic class prog {\n    public static void main(String[] args) throws Exception {\n        ${className}.main(args);\n    }\n}\n`;
}

export async function executeWandbox(rawLanguage: string, rawCode: string): Promise<RemoteRunResult> {
  const { language, valid } = resolveLanguage(rawLanguage);
  if (!valid) return fail(language, "Unknown sandbox language: " + rawLanguage, "error", "wandbox");
  if (!rawCode.trim()) return fail(language, "The sandbox received an empty artifact.", "error", "wandbox");

  const compiler = WANDBOX_COMPILERS[language.id];
  if (!compiler) return fail(language, "Wandbox does not provide a " + language.label + " compiler.", "error", "wandbox");

  const source = rawCode.length > MAX_CODE_CHARS ? rawCode.slice(0, MAX_CODE_CHARS) : rawCode;
  const code = language.id === "java" ? wandboxJavaSource(source) : source;
  const filename =
    language.id === "java" ? "prog.java" : (PISTON_LANGUAGES[language.id]?.filename ?? "main.txt");
  const options = WANDBOX_OPTIONS[language.id];
  const body = JSON.stringify({
    compiler,
    code,
    filename,
    execute: true,
    stdin: "",
    ...(options ? { options } : {}),
  });

  async function compileOnce(): Promise<{ response: Response; payload: WandboxPayload }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), RUN_DEADLINE_MS);
    try {
      const response = await fetch(WANDBOX_BASE + "/api/compile.json", {
        method: "POST",
        headers: { "Content-Type": "application/json", "User-Agent": USER_AGENT },
        body,
        cache: "no-store",
        signal: controller.signal,
      });
      const payload = (await response.json().catch(() => ({}))) as WandboxPayload;
      return { response, payload };
    } finally {
      clearTimeout(timer);
    }
  }

  // Wandbox occasionally returns status 126 with an OCI scheduler error; that
  // is provider infrastructure, not the artifact. Retry it once.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const { response, payload } = await compileOnce();
      const infraText = [
        payload.program_error, payload.compiler_error, payload.compiler_message, payload.error,
      ].filter(Boolean).join("\n");
      const infraFailure =
        /OCI runtime error|Resource temporarily unavailable|failed to exec pid1|catatonit/i.test(infraText);
      if (infraFailure) {
        if (attempt === 0) {
          await wait(600);
          continue;
        }
        return fail(
          language,
          "Wandbox infrastructure is unavailable: " + infraText.trim().slice(0, 300),
          "error", "wandbox", true,
        );
      }

      if (!response.ok) {
        return fail(
          language,
          payload.error ?? `Wandbox rejected the artifact (HTTP ${response.status}).`,
          "error", "wandbox", false,
        );
      }
      if (payload.status === null || payload.status === undefined) {
        return fail(language, payload.error ?? "Wandbox returned no compilation result.", "error", "wandbox");
      }

      const stdout = clamp(payload.program_output ?? payload.program_message ?? "");
      const stderr = clamp(payload.program_error ?? "");
      const build = clamp(
        [payload.compiler_output, payload.compiler_error, payload.compiler_message]
          .filter(Boolean)
          .join("\n"),
      );
      const ok = payload.status === "0";

      return {
        ok,
        status: ok ? "success" : "error",
        language: language.id,
        languageLabel: language.label,
        stdout,
        stderr,
        build,
        exitCode: payload.status,
        duration: null,
        memory: null,
        transport: "wandbox",
        ran: true,
        networkError: false,
        message: ok ? undefined : `Wandbox compiler exited with status ${payload.status}.`,
      };
    } catch (error) {
      const offline = isOfflineError(error);
      const timedOut = error instanceof Error && error.name === "AbortError";
      const message = offline
        ? "Wandbox could not be reached (offline or network error)."
        : timedOut
          ? "Wandbox timed out before an artifact could be compiled."
          : error instanceof Error ? error.message : "Wandbox could not be reached.";
      return fail(language, message, timedOut ? "timeout" : "error", "wandbox", offline);
    }
  }

  return fail(language, "Wandbox returned no compilation result.", "error", "wandbox");
}