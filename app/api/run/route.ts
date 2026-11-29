import type { NextRequest } from "next/server";
import { executeLocal } from "@/lib/hostRunner";
import {
  findLanguage,
  type LanguageId,
  type RunnerLanguage,
} from "@/lib/languages";
import { executeLocalSqlScript } from "@/lib/localSql";
import {
  executePaiza,
  executePiston,
  executeWandbox,
  isOfflineError,
  type RemoteRunResult,
} from "@/lib/runner";
import { transform } from "sucrase";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Friendly toolchain name for the honest offline diagnostic. */
const LOCAL_COMPILERS: Partial<Record<LanguageId, string>> = {
  javascript: "node",
  typescript: "node",
  tsx: "node",
  python: "python3",
  java: "javac / java",
  c: "gcc",
  cpp: "g++",
  csharp: "csc",
  go: "go",
  rust: "rustc",
  ruby: "ruby",
  php: "php",
  kotlin: "kotlinc / java",
  swift: "swiftc",
  scala: "scala",
  haskell: "runghc",
  elixir: "elixir",
  fsharp: "dotnet fsi",
  d: "dmd",
  perl: "perl",
  r: "Rscript",
  bash: "bash",
  sql: "sqlite3",
  scheme: "guile",
  commonlisp: "sbcl",
  vb: "vbc",
  objectivec: "clang",
  coffeescript: "coffee",
  cobol: "cobc",
  powershell: "powershell",
  lua: "lua",
};

function compilerFor(language: RunnerLanguage): string {
  return LOCAL_COMPILERS[language.id] ?? language.label.toLowerCase();
}

/**
 * Never let an unexpected runner exception escape as HTTP 500.
 */
function unavailable(
  label: string,
  language: LanguageId,
  message?: string,
): RemoteRunResult {
  return {
    ok: false,
    status: "error",
    language,
    languageLabel: label,
    stdout: "",
    stderr: "",
    build: "",
    exitCode: "1",
    duration: null,
    memory: null,
    transport: "none",
    ran: false,
    networkError: true,
    message:
      message ??
      `[OFFLINE RUNTIME UNAVAILABLE] No local compiler found for ${label} and remote runners are offline. Connect to the internet (or deploy to Vercel) to execute real ${label} binaries.`,
  };
}

/**
 * Offline with no real toolchain: say so. No regex evaluator, no guessed
 * `undefined`, no fabricated stdout.
 */
function offlineDiagnostic(language: RunnerLanguage): RemoteRunResult {
  const diagnostic =
    `[OFFLINE COMPILER NOT INSTALLED] Real execution for ${language.label} ` +
    `requires internet access (cloud compiler) or a local ${compilerFor(language)} toolchain in PATH.`;
  return {
    ...unavailable(language.label, language.id, diagnostic),
    stderr: diagnostic,
  };
}

/**
 * SQL is executed by the deterministic in-browser-compatible engine here too,
 * so `/api/run` prints the same real pipe-delimited rows as TEST SANDBOX.
 */
function runSql(source: string, label: string): RemoteRunResult {
  const script = executeLocalSqlScript(source);
  const stdout: string[] = [];

  // Only real query rows reach stdout (e.g. `1|Banshee`), just like Python's
  // bare `print(...)`; DDL/DML status noise stays out of the terminal.
  for (const result of script.results) {
    if (result.columns.length > 0) {
      for (const row of result.rows) stdout.push(row.join("|"));
    }
  }

  const ok = !script.error;
  return {
    ok,
    status: ok ? "success" : "error",
    language: "sql",
    languageLabel: label,
    stdout: stdout.join("\n"),
    stderr: script.error ?? "",
    build: "",
    exitCode: ok ? "0" : "1",
    duration: null,
    memory: null,
    transport: "local",
    ran: true,
    networkError: false,
    message: script.error,
  };
}

/**
 * TypeScript (and TSX) are transpiled to plain JavaScript before they leave
 * the browser. Paiza/Piston TypeScript runners reject several valid constructs,
 * so the canonical JS artifact is used for every non-browser layer.
 */
function prepareRemoteSource(
  id: LanguageId,
  source: string,
): { language: string; code: string } {
  if (id !== "typescript" && id !== "tsx") return { language: id, code: source };
  try {
    return {
      language: "javascript",
      code: transform(source, {
        transforms: id === "tsx" ? ["typescript", "jsx", "imports"] : ["typescript", "imports"],
        jsxRuntime: "classic",
        production: true,
        disableESTransforms: true,
      }).code,
    };
  } catch {
    return { language: id, code: source };
  }
}

/** A provider that crashed is a provider error, never an offline verdict. */
function crashed(
  language: RunnerLanguage,
  provider: RemoteRunResult["transport"],
  error: unknown,
): RemoteRunResult {
  return {
    ...unavailable(
      language.label,
      language.id,
      error instanceof Error ? error.message : String(error),
    ),
    transport: provider ?? "none",
    networkError: isOfflineError(error),
  };
}

export async function POST(req: NextRequest): Promise<Response> {
  let language = "";
  let code = "";

  try {
    const body = (await req.json()) as {
      language?: unknown;
      code?: unknown;
    };
    if (typeof body.language === "string") language = body.language;
    if (typeof body.code === "string") code = body.code;
  } catch {
    return Response.json(
      { ok: false, message: "The remote pyre rejected the offering (invalid JSON)." },
      { status: 400 },
    );
  }

  if (language.trim().length === 0 || code.trim().length === 0) {
    return Response.json(
      { ok: false, message: "A language and a non-empty artifact are required." },
      { status: 400 },
    );
  }

  const selected = findLanguage(language.trim());
  const source = code;

  try {
    if (selected.id === "sql") return json(runSql(source, selected.label));

    const prepared = prepareRemoteSource(selected.id, source);
    // `executePaiza` / `executePiston` resolve the registry id themselves and
    // map it to their own dialect ids; passing `paiza` here would be wrong.
    const remoteLanguage = prepared.language;
    const remoteCode = prepared.code;

    // Try working cloud compilers in sequence: Wandbox → Paiza → Piston.
    // Every provider request has a hard 10s timeout. A real compiler result —
    // success OR a genuine compile/runtime failure — is returned verbatim.
    // Provider outages only advance to the next provider.
    const cloudResults: RemoteRunResult[] = [];
    let chosen: RemoteRunResult | null = null;

    const providers: Array<{
      transport: RemoteRunResult["transport"];
      execute: (language: string, code: string) => Promise<RemoteRunResult>;
    }> = [
      { transport: "wandbox", execute: executeWandbox },
      { transport: "paiza", execute: executePaiza },
      { transport: "piston", execute: executePiston },
    ];

    for (const provider of providers) {
      let result: RemoteRunResult;
      try {
        result = await provider.execute(remoteLanguage, remoteCode);
      } catch (error) {
        result = crashed(selected, provider.transport, error);
      }
      cloudResults.push(result);
      if (result.ok || result.ran) {
        chosen = result;
        break;
      }
    }

    if (!chosen) {
      let local: RemoteRunResult;
      try {
        local = await executeLocal(selected.id, source);
      } catch (error) {
        local = crashed(selected, "local", error);
      }

      if (local.ok || local.ran) {
        chosen = local;
      } else if (cloudResults.every((result) => result.networkError)) {
        // Only a true connectivity failure (DNS / refused / unreachable route)
        // earns the offline diagnostic.
        chosen = offlineDiagnostic(selected);
      } else {
        const errors = cloudResults
          .map((result) => `${result.transport ?? "cloud"}: ${result.message ?? "no result"}`)
          .join("\n");
        chosen = {
          ...unavailable(
            selected.label,
            selected.id,
            errors || "Every cloud compiler declined the artifact.",
          ),
          networkError: false,
          stderr: errors,
        };
      }
    }

    return json(chosen);
  } catch (error) {
    return json(
      unavailable(
        selected.label,
        selected.id,
        error instanceof Error ? error.message : "The execution pipeline failed.",
      ),
    );
  }
}

function json(result: RemoteRunResult): Response {
  return Response.json(result, {
    status: 200,
    headers: { "Cache-Control": "no-store" },
  });
}
