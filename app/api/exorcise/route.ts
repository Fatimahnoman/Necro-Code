import type { NextRequest } from "next/server";
import {
  type ApiSigils,
  hasLiveSigils,
  resolveSigils,
  sigilsFromHeaders,
} from "@/lib/apiSigils";
import { exorciseArtifact } from "@/lib/exorcist";
import { findLanguage, isLanguageId } from "@/lib/languages";
import { validateFullRewrite, tryLiveExorcism, type LiveBug } from "@/lib/liveEngine";
import { healthScore } from "@/lib/report";
import {
  DEFAULT_ENGINE,
  type EngineInfo,
  type ExorcismReport,
} from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 60;

/** Abusive payload guard — 1,000+ line artifacts stay completely intact. */
const MAX_CODE_CHARS = 400_000;
const MAX_DIRECTIVE_CHARS = 500;

interface ExorcisePayload {
  code: string;
  directive: string;
  language: string;
}

function parsePayload(body: unknown): ExorcisePayload {
  const value = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const code = typeof value.code === "string" ? value.code.slice(0, MAX_CODE_CHARS) : "";
  return {
    code,
    directive: typeof value.directive === "string" ? value.directive.slice(0, MAX_DIRECTIVE_CHARS) : "",
    language: typeof value.language === "string" ? value.language : "javascript",
  };
}

function mergeFixes(base: ExorcismReport, cleaned: ExorcismReport): ExorcismReport {
  const seen = new Set<string>();
  const appliedFixes = [...base.appliedFixes, ...cleaned.appliedFixes].filter((fix) => {
    const key = `${fix.id}:${fix.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const remainingKeys = new Set(cleaned.remaining.map((bug) => `${bug.id}:${bug.line}`));
  return {
    ...base,
    fixed: cleaned.fixed,
    remaining: cleaned.remaining,
    appliedFixes,
    summary: {
      ...base.summary,
      fixed: appliedFixes.filter(
        (fix) => !remainingKeys.has(`${fix.id}:${fix.line}`),
      ).length,
      unresolved: cleaned.remaining.length,
      healthAfter: cleaned.summary.healthAfter,
    },
  };
}

/** Fold the live model's structured diagnostics into the full-file report. */
function applyLiveDiagnostics(
  report: ExorcismReport,
  bugs: LiveBug[],
  original: string,
): ExorcismReport {
  if (bugs.length === 0) return report;

  const sourceLines = original.split("\n");
  const seen = new Set(report.findings.map((bug) => `${bug.id}:${bug.line}`));
  const findings = [...report.findings];
  const appliedFixes = [...report.appliedFixes];

  bugs.forEach((bug, index) => {
    const line = Math.max(1, Math.min(bug.line, sourceLines.length));
    const id = `live-${index}-${line}`;
    if (seen.has(id)) return;
    seen.add(id);
    findings.push({
      id,
      title: bug.category,
      severity: bug.severity,
      line,
      column: 1,
      message: bug.message,
      hint: bug.fix,
      fixable: true,
      snippet: sourceLines[line - 1]?.slice(0, 120) ?? "",
      category: bug.category,
      fix: bug.fix,
    });
    appliedFixes.push({
      id,
      title: bug.category,
      line,
      description: bug.fix,
    });
  });

  const remainingKeys = new Set(report.remaining.map((bug) => `${bug.id}:${bug.line}`));
  const countedFixes = appliedFixes.filter((fix) => !remainingKeys.has(`${fix.id}:${fix.line}`));

  return {
    ...report,
    findings,
    appliedFixes,
    summary: {
      ...report.summary,
      detected: findings.length,
      fixed: countedFixes.length,
      unresolved: report.remaining.length,
      critical: findings.filter((bug) => bug.severity === "critical").length,
      warning: findings.filter((bug) => bug.severity === "warning").length,
      info: findings.filter((bug) => bug.severity === "info").length,
      healthBefore: healthScore(findings),
      healthAfter: healthScore(report.remaining),
    },
  };
}

async function perform(
  payload: ExorcisePayload,
  sigils: ApiSigils,
): Promise<Response> {
  const language = isLanguageId(payload.language) ? payload.language : "javascript";
  const code = payload.code.trim().length > 0 ? payload.code.replace(/\r\n?/g, "\n") : "";

  if (code.length === 0) {
    return Response.json(
      { ok: false, message: "A non-empty code artifact is required." },
      { status: 400 },
    );
  }

  // The deterministic engine always produces a complete, full-file report.
  const base = exorciseArtifact(code, language);
  let report = base;
  let engine: EngineInfo = DEFAULT_ENGINE;
  let liveUsed = false;
  let fallbackReason = "";

  if (hasLiveSigils(sigils)) {
    try {
      const live = await tryLiveExorcism({
        // The deterministic engine owns mechanical repairs. The model only
        // audits the already-repaired baseline, so it cannot undo safe fixes.
        code: base.fixed,
        directive: payload.directive,
        findings: base.findings,
        sigils,
        language: findLanguage(language).label,
      });

      if (live) {
        // A live response is only accepted when it kept the whole file.
        // Malformed JSON, empty output or truncation falls back silently.
        const check = validateFullRewrite(code, live.code, language, base.fixed);
        if (check.ok) {
          engine = live.engine;
          report = applyLiveDiagnostics(
            mergeFixes(base, exorciseArtifact(live.code, language)),
            live.bugs,
            code,
          );
          liveUsed = true;
        } else {
          fallbackReason = check.reason;
        }
      } else {
        fallbackReason = "no live provider returned a usable full-file rewrite";
      }
    } catch (cause) {
      // A provider failure must never turn an exorcism into HTTP 500.
      fallbackReason =
        cause instanceof Error && cause.message
          ? `live engine unavailable: ${cause.message.slice(0, 200)}`
          : "live engine unavailable";
    }
  }

  return Response.json(
    {
      ok: true,
      ...report,
      report,
      engine,
      liveUsed,
      fallbackReason,
      meta: {
        language,
        lines: report.summary.lines,
        chars: report.summary.chars,
        // Repairs only add lines/guards; a shorter artifact means truncation.
        fullFile: report.fixed.split("\n").length >= report.original.split("\n").length,
      },
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  let body: unknown = null;
  try {
    body = await req.json();
  } catch {
    // Fall through with an empty payload and let the 400 below explain it.
  }
  return perform(parsePayload(body), resolveSigils(sigilsFromHeaders(req.headers)));
}

export async function GET(req: NextRequest): Promise<Response> {
  const params = req.nextUrl.searchParams;
  return perform(
    {
      code: params.get("code") ?? "",
      directive: params.get("directive") ?? "",
      language: params.get("language") ?? "javascript",
    },
    resolveSigils(sigilsFromHeaders(req.headers)),
  );
}
