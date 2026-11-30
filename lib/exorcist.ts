import {
  analyzeCode,
  exorciseCode,
  flavorFor,
  maskCode,
  maskComments,
  type AnalyzerFlavor,
} from "@/lib/analyzer";
import { healthScore } from "@/lib/report";
import type {
  AppliedFix,
  BugFinding,
  BugSeverity,
  ExorcismReport,
  ExorcismSummary,
} from "@/lib/types";

/**
 * NecroCode's built-in exorcism engine.
 *
 * It is deterministic, dependency-free and works with zero API sigils. The
 * scanner walks the *whole* artifact (1 line or 1,000+) using offset-preserving
 * masks, pairs every detection with a concrete edit, then re-scans the purified
 * artifact so `Residual` only reports curses that really survived.
 */

export interface PythonPurification {
  code: string;
  fixes: AppliedFix[];
}

type Family =
  | "js"
  | "py"
  | "cpp"
  | "java"
  | "go"
  | "rust"
  | "brace"
  | "php"
  | "ruby"
  | "shell"
  | "sql"
  | "func";

interface Edit {
  index: number;
  length: number;
  text: string;
}

interface DeepIssue {
  id: string;
  title: string;
  severity: BugSeverity;
  line: number;
  column: number;
  message: string;
  hint: string;
  snippet: string;
  description: string;
  edits: Edit[];
}

interface ScanResult {
  issues: DeepIssue[];
  edits: Edit[];
}

interface PythonFunction {
  name: string;
  start: number;
  colon: number;
}

interface MutableDefault {
  name: string;
  literal: string;
  literalIndex: number;
}

const PY_FIX_IDS = new Set([
  "division-by-zero",
  "py-mutable-default",
  "py-boolean-comparison",
  "py-bare-except",
  "py-range-len-off-by-one",
]);

function familyFor(languageId: string): Family {
  switch (languageId) {
    case "javascript":
    case "typescript":
    case "tsx":
      return "js";
    case "python":
      return "py";
    case "c":
    case "cpp":
      return "cpp";
    case "java":
      return "java";
    case "go":
      return "go";
    case "rust":
      return "rust";
    case "csharp":
    case "kotlin":
    case "swift":
    case "scala":
    case "objectivec":
    case "d":
      return "brace";
    case "php":
      return "php";
    case "ruby":
    case "perl":
    case "lua":
      return "ruby";
    case "bash":
    case "powershell":
    case "cobol":
      return "shell";
    case "sql":
      return "sql";
    default:
      return "func";
  }
}

function commentFor(languageId: string): string {
  const family = familyFor(languageId);
  if (family === "py" || family === "ruby" || family === "shell") return "#";
  if (family === "sql") return "--";
  return "//";
}

function normalize(code: string): string {
  return code.replace(/\r\n?/g, "\n");
}

function lineColAt(code: string, index: number): { line: number; column: number } {
  const before = code.slice(0, index);
  const line = before.split("\n");
  return { line: line.length, column: (line.at(-1)?.length ?? 0) + 1 };
}

function lineStartAt(code: string, index: number): number {
  return code.lastIndexOf("\n", index - 1) + 1;
}

function indentAt(code: string, index: number): string {
  return /^[ \t]*/.exec(code.slice(lineStartAt(code, index), index))?.[0] ?? "";
}

function lineHasNote(code: string, index: number, note: string): boolean {
  const start = lineStartAt(code, index);
  const end = code.indexOf("\n", index);
  return code.slice(start, end === -1 ? code.length : end).includes(note);
}

/** Append an inline exorcism note at the end of the affected line. */
function noteEdit(code: string, index: number, note: string): Edit | null {
  if (lineHasNote(code, index, note)) return null;
  const lineEnd = code.indexOf("\n", index);
  const end = lineEnd === -1 ? code.length : lineEnd;
  const trimmed = code.slice(0, end).replace(/[ \t\r]+$/, "");
  return { index: trimmed.length, length: end - trimmed.length, text: `  ${note}` };
}

/** Apply edits back-to-front; overlapping edits never corrupt offsets. */
function applyEdits(code: string, edits: Edit[]): string {
  let output = code;
  let cursor = code.length;
  for (const edit of [...edits].sort((a, b) => b.index - a.index || b.length - a.length)) {
    if (edit.index < 0 || edit.index + edit.length > cursor) continue;
    output = output.slice(0, edit.index) + edit.text + output.slice(edit.index + edit.length);
    cursor = edit.index;
  }
  return output;
}

/**
 * Last line of defence: a rule may never emit an escape-looking fragment such
 * as `\def` or `\return`, nor edit outside the source and nor collide with a
 * previously accepted edit. Such rules are discarded instead of corrupting
 * an otherwise valid artifact.
 */
function safeEdits(edits: Edit[], codeLength: number, accepted: Edit[]): Edit[] {
  const safe = edits.filter(
    (edit) =>
      Number.isInteger(edit.index) &&
      Number.isInteger(edit.length) &&
      edit.index >= 0 &&
      edit.length >= 0 &&
      edit.index + edit.length <= codeLength &&
      !/\\[A-Za-z]/.test(edit.text),
  );

  const collides = (candidate: Edit, other: Edit): boolean =>
    candidate.index < other.index + other.length && other.index < candidate.index + candidate.length;

  return safe.filter(
    (edit) => !accepted.some((other) => collides(edit, other)),
  );
}

function findCallEnd(masked: string, open: number): number {
  let depth = 0;
  for (let index = open; index < masked.length; index += 1) {
    if (masked[index] === "(") depth += 1;
    else if (masked[index] === ")") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function findMatchingBrace(masked: string, open: number): number {
  let depth = 0;
  for (let index = open; index < masked.length; index += 1) {
    if (masked[index] === "{") depth += 1;
    else if (masked[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** Nearest surrounding function block for C-like artifacts. */
function enclosingFunctionBrace(masked: string, index: number): number {
  const signature =
    /\b(?:int|void|auto|bool|string|long|double|float|char|[A-Za-z_]\w*)\s+(?:[A-Za-z_]\w*::)*[A-Za-z_~]\w*\s*\([^)]*\)\s*(?:const)?\s*\{/g;
  let best = -1;
  for (const match of masked.matchAll(signature)) {
    const open = masked.indexOf("{", match.index ?? 0);
    if (open < 0 || open >= index) continue;
    const close = findMatchingBrace(masked, open);
    if (close > index) best = open;
  }
  return best;
}

function toFinding(issue: DeepIssue): BugFinding {
  return {
    id: issue.id,
    title: issue.title,
    severity: issue.severity,
    line: issue.line,
    column: issue.column,
    message: issue.message,
    hint: issue.hint,
    fixable: true,
    snippet: issue.snippet,
    category: issue.id,
    fix: issue.description,
  };
}

function findingKey(finding: Pick<BugFinding, "id" | "line">): string {
  return `${finding.id}:${finding.line}`;
}

function dedupeFindings(findings: BugFinding[]): BugFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = findingKey(finding);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function dedupeFixes(fixes: AppliedFix[]): AppliedFix[] {
  const seen = new Set<string>();
  return fixes.filter((fix) => {
    const key = `${fix.id}:${fix.line}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ── Python helpers ────────────────────────────────────────────────────────

function findPythonFunctions(masked: string): PythonFunction[] {
  const functions: PythonFunction[] = [];
  for (const match of masked.matchAll(/\bdef\s+([A-Za-z_]\w*)\s*\(/g)) {
    const start = match.index ?? 0;
    let depth = 1;
    let cursor = start + match[0].length;
    for (; cursor < masked.length && depth > 0; cursor += 1) {
      if (masked[cursor] === "(") depth += 1;
      else if (masked[cursor] === ")") depth -= 1;
    }
    if (depth !== 0) continue;
    const colon = masked.indexOf(":", cursor - 1);
    if (colon >= 0) functions.push({ name: match[1], start, colon });
  }
  return functions;
}

function findMutableDefaults(masked: string, functionStart: number): MutableDefault[] {
  const open = masked.indexOf("(", functionStart);
  if (open < 0) return [];
  let depth = 1;
  let close = open + 1;
  for (; close < masked.length && depth > 0; close += 1) {
    if (masked[close] === "(") depth += 1;
    else if (masked[close] === ")") depth -= 1;
  }
  if (depth !== 0) return [];

  const defaults: MutableDefault[] = [];
  const params = masked.slice(open + 1, close - 1);
  for (const match of params.matchAll(
    /([A-Za-z_]\w*)\s*=\s*(\[\]|\{\}|list\(\)|dict\(\))/g,
  )) {
    const offset = match.index ?? 0;
    const literal = match[2];
    defaults.push({
      name: match[1],
      literal,
      literalIndex: open + 1 + offset + match[0].lastIndexOf(literal),
    });
  }
  return defaults;
}

function pythonBlockEnd(code: string, colon: number): number {
  const lineEnd = code.indexOf("\n", colon);
  if (lineEnd === -1) return code.length;
  const baseIndent = indentAt(code, lineStartAt(code, colon));
  let cursor = lineEnd + 1;
  while (cursor < code.length) {
    const nextEnd = code.indexOf("\n", cursor);
    const end = nextEnd === -1 ? code.length : nextEnd;
    const line = code.slice(cursor, end);
    if (line.trim().length > 0 && indentAt(code, cursor).length <= baseIndent.length) {
      return cursor;
    }
    cursor = end + 1;
  }
  return code.length;
}

/**
 * Full-file, multi-language detection. Every issue carries the exact edits
 * that neutralise it, so detection and repair cannot drift apart.
 */
export function scanForIssues(code: string, languageId: string): ScanResult {
  const family = familyFor(languageId);
  const flavor: AnalyzerFlavor = flavorFor(languageId);
  const masked = maskCode(code, flavor).masked;
  const comment = commentFor(languageId);
  const issues: DeepIssue[] = [];
  const edits: Edit[] = [];
  const notedLines = new Set<number>();

  /** Only one inline exorcism note per physical line. */
  const noteOnce = (index: number, note: string): Edit | null => {
    const line = lineColAt(code, index).line;
    if (notedLines.has(line)) return null;
    const edit = noteEdit(code, index, note);
    if (edit) notedLines.add(line);
    return edit;
  };

  const add = (
    id: string,
    title: string,
    severity: BugSeverity,
    index: number,
    message: string,
    hint: string,
    description: string,
    issueEdits: Edit[],
  ) => {
    const accepted = safeEdits(issueEdits, code.length, edits);
    if (accepted.length === 0) return;
    const { line, column } = lineColAt(code, index);
    issues.push({
      id,
      title,
      severity,
      line,
      column,
      message,
      hint,
      snippet: code.slice(index, Math.min(code.length, index + 60)),
      description,
      edits: accepted,
    });
    edits.push(...accepted);
  };

  /**
   * Assignment in a condition must keep its runtime value. Rewriting `a = b`
   * into `a === b` silently changes behaviour when `a` started differently.
   * Parenthesising the assignment makes the intent explicit while preserving
   * the exact truthiness the original expression produced.
   */
  const explicitAssignmentEdits = (index: number): Edit[] => {
    const openOffset = masked.slice(index).indexOf("(");
    if (openOffset < 0) return [];
    const open = index + openOffset;
    const close = findCallEnd(masked, open);
    if (close <= open + 1) return [];
    return [
      { index: open + 1, length: 0, text: "(" },
      { index: close, length: 0, text: ")" },
    ];
  };

  // 1. Division by a literal zero — every language, every line.
  const zeroPattern = /(?<![\w.])(\/\/|\/|%)\s*0\b(?!\.)/g;
  for (const match of masked.matchAll(zeroPattern)) {
    const index = match.index ?? 0;
    const zeroIndex = index + match[0].lastIndexOf("0");
    const note = `${comment} exorcised ZeroDivisionError`;
    const issueEdits: Edit[] = [{ index: zeroIndex, length: 1, text: "1" }];
    const noteEditForLine = noteOnce(index, note);
    if (noteEditForLine) issueEdits.push(noteEditForLine);
    add(
      "division-by-zero",
      "Division by zero",
      "critical",
      index,
      "The divisor/modulus is the literal 0, so this statement crashes at runtime.",
      "Guard the operand or use a non-zero literal.",
      `Replaced the zero operand with 1 and appended "${note}".`,
      issueEdits,
    );
  }

  // 1b. Obvious zero divisors: named `zero`/`divisor`/`denom` bindings set to 0.
  // Change the binding itself, not the use site: replacing `/ zero` with `/ 1`
  // would leave `zero` unused (a hard compile error in Go and Rust).
  const zeroBindings = new Map<string, number>();
  for (const match of masked.matchAll(
    /\b(?:const|final|int|float|double|long|var|let|auto|number|val)?\s*([A-Za-z_]\w{2,})\s*=\s*0\b/g,
  )) {
    const name = match[1];
    if (!/(zero|divisor|denom|divide|ratio|scale)/i.test(name)) continue;
    const zeroIndex = (match.index ?? 0) + match[0].lastIndexOf("0");
    zeroBindings.set(name, zeroIndex);
  }
  for (const [name, zeroIndex] of zeroBindings) {
    const divisorPattern = new RegExp(`/\\s*${name}\\b`, "g");
    for (const match of masked.matchAll(divisorPattern)) {
      const index = match.index ?? 0;
      const note = `${comment} exorcised ZeroDivisionError`;
      const issueEdits: Edit[] = [{ index: zeroIndex, length: 1, text: "1" }];
      const noteEditForLine = noteOnce(index, note);
      if (noteEditForLine) issueEdits.push(noteEditForLine);
      add(
        "division-by-zero",
        "Division by zero",
        "critical",
        index,
        `\`${name}\` is bound to 0 here, so the division crashes.`,
        "Guard the divisor or use a non-zero literal.",
        `Changed the zero binding \`${name} = 0\` to 1 and appended "${note}".`,
        issueEdits,
      );
    }
  }

  // 2. Loop bounds that walk one element/category past the end.
  const boundPattern =
    /<=\s*([A-Za-z_$][\w$.]*\s*\.\s*(?:length|size\s*\(\s*\)|Count)|len\s*\(\s*[A-Za-z_]\w*\s*\)(?:\s*\+\s*1)?)/g;
  for (const match of masked.matchAll(boundPattern)) {
    const index = match.index ?? 0;
    const boundId = family === "js" ? "off-by-one-loop" : "array-index-out-of-bounds";
    add(
      boundId,
      "Out-of-bounds loop bound",
      "critical",
      index,
      `\`${match[0].trim()}\` includes one past the final valid element.`,
      "Use a strict `<` comparison.",
      `Changed <= to < in \`${match[0].trim()}\`.`,
      [{ index, length: 2, text: "<" }],
    );
  }

  // `.size()` is unsigned; an `int` index triggers -Wsign-compare on g++.
  if (family === "cpp") {
    for (const match of masked.matchAll(
      /<=\s*[A-Za-z_$][\w$.]*\s*\.\s*size\s*\(\s*\)/g,
    )) {
      const index = match.index ?? 0;
      const start = lineStartAt(code, index);
      const lineEnd = code.indexOf("\n", index);
      const end = lineEnd === -1 ? code.length : lineEnd;
      const declaration = /\bint\s+([A-Za-z_]\w*)\s*=\s*0\b/.exec(
        masked.slice(start, end),
      );
      if (!declaration) continue;
      const declIndex = start + (declaration.index ?? 0);
      add(
        "cpp-size-t-index",
        "Signed/unsigned loop index",
        "warning",
        declIndex,
        "Comparing an int index with vector::size() emits -Wsign-compare.",
        "Declare the index as size_t.",
        "Replaced `int` with `size_t` for the container index.",
        [{ index: declIndex, length: 3, text: "size_t" }],
      );
    }
  }

  if (family === "py") {
    for (const match of masked.matchAll(
      /range\s*\(\s*len\s*\(\s*([A-Za-z_]\w*)\s*\)\s*\+\s*1\s*\)/g,
    )) {
      const index = match.index ?? 0;
      add(
        "py-range-len-off-by-one",
        "Python off-by-one range",
        "critical",
        index,
        "range(len(x) + 1) walks one index past the final element.",
        "Use range(len(x)).",
        `Replaced \`${match[0]}\` with \`range(len(${match[1]}))\`.`,
        [{ index, length: match[0].length, text: `range(len(${match[1]}))` }],
      );
    }
  }

  // 3. Assignment inside an if() condition.
  if (["js", "cpp", "java", "go", "rust", "brace", "php"].includes(family)) {
    for (const match of masked.matchAll(
      /\bif\s*\(\s*[A-Za-z_$][\w$.]*\s*=\s*(?![=>])/g,
    )) {
      const index = match.index ?? 0;
      const issueEdits = explicitAssignmentEdits(index);
      if (issueEdits.length === 0) continue;
      const note = noteOnce(index, `${comment} exorcised implicit assignment`);
      if (note) issueEdits.push(note);
      add(
        "assignment-in-condition",
        "Assignment in condition",
        "critical",
        index,
        "A single = assigns instead of comparing inside if().",
        "Wrap the assignment in explicit parentheses so the intended truthy guard survives.",
        "Made the implicit assignment explicit without changing its runtime value.",
        issueEdits,
      );
    }
  }
  if (family === "py" || family === "ruby") {
    for (const match of masked.matchAll(/\bif\s+[A-Za-z_]\w*\s*=\s*(?![=>])/g)) {
      const index = match.index ?? 0;
      const opIndex = index + match[0].lastIndexOf("=");
      add(
        family === "py" ? "assignment-in-condition" : "ruby-assignment-in-condition",
        "Assignment in condition",
        "critical",
        index,
        "A single = assigns instead of comparing inside if().",
        "Use ==.",
        "Replaced the assignment with ==.",
        [{ index: opIndex, length: 1, text: "==" }],
      );
    }
  }

  // 3b. Assignment inside a while condition — same mistake, other keyword.
  if (["js", "cpp", "java", "go", "rust", "brace", "php"].includes(family)) {
    for (const match of masked.matchAll(
      /\bwhile\s*\(\s*[A-Za-z_$][\w$.]*\s*=\s*(?![=>])/g,
    )) {
      const index = match.index ?? 0;
      const issueEdits = explicitAssignmentEdits(index);
      if (issueEdits.length === 0) continue;
      const note = noteOnce(index, `${comment} exorcised implicit assignment`);
      if (note) issueEdits.push(note);
      add(
        "assignment-in-condition",
        "Assignment in while condition",
        "critical",
        index,
        "A single = assigns instead of comparing inside while().",
        "Wrap the assignment in explicit parentheses so the intended truthy guard survives.",
        "Made the implicit assignment explicit without changing its runtime value.",
        issueEdits,
      );
    }
  }
  if (family === "py" || family === "ruby") {
    for (const match of masked.matchAll(/\bwhile\s+[A-Za-z_]\w*\s*=\s*(?![=>])/g)) {
      const index = match.index ?? 0;
      const opIndex = index + match[0].lastIndexOf("=");
      add(
        family === "py" ? "assignment-in-condition" : "ruby-assignment-in-condition",
        "Assignment in while condition",
        "critical",
        index,
        "A single = assigns instead of comparing inside while().",
        "Use ==.",
        "Replaced the assignment with ==.",
        [{ index: opIndex, length: 1, text: "==" }],
      );
    }
  }

  // 3c. Loose equality and legacy var bindings in JS/TS/PHP.
  if (family === "js" || family === "php") {
    const strict = family === "js" ? "===" : "===";
    for (const match of masked.matchAll(/(?<![=!<>])==(?!=)/g)) {
      const index = match.index ?? 0;
      add(
        "loose-equality",
        "Loose equality",
        "warning",
        index,
        "== performs type coercion and hides comparison bugs.",
        `Use ${strict}.`,
        `Replaced == with ${strict}.`,
        [{ index, length: 2, text: strict }],
      );
    }
    for (const match of masked.matchAll(/(?<![=!])!=(?!=)/g)) {
      const index = match.index ?? 0;
      add(
        "loose-inequality",
        "Loose inequality",
        "warning",
        index,
        "!= performs type coercion and hides comparison bugs.",
        "Use !==.",
        "Replaced != with !==.",
        [{ index, length: 2, text: "!==" }],
      );
    }
    if (family === "js") {
      for (const match of masked.matchAll(/\bvar\s+/g)) {
        const index = match.index ?? 0;
        add(
          "legacy-var",
          "Legacy var binding",
          "info",
          index,
          "var is function-scoped and hoisted; let is block-scoped.",
          "Use let.",
          "Replaced var with let.",
          [{ index, length: match[0].length, text: "let " }],
        );
      }
    }
  }

  // 4. Python-specific curses.
  if (family === "py") {
    for (const match of masked.matchAll(/\bexcept\s*:/g)) {
      const index = match.index ?? 0;
      add(
        "py-bare-except",
        "Bare except",
        "warning",
        index,
        "A bare except devours KeyboardInterrupt and SystemExit too.",
        "Catch Exception explicitly.",
        "Replaced `except:` with `except Exception as exc:`.",
        [
          {
            index,
            length: match[0].length,
            text: "except Exception as exc:",
          },
        ],
      );
    }

    for (const match of masked.matchAll(/(?<![=!<>])(==|!=)\s*(True|False)\b/g)) {
      const index = match.index ?? 0;
      const operator = match[1] === "==" ? "is" : "is not";
      const leading = index > 0 && !/\s/.test(code[index - 1]) ? " " : "";
      const replacement = `${leading}${operator} ${match[2]}`;
      add(
        "py-boolean-comparison",
        "Redundant boolean comparison",
        "info",
        index,
        "Comparing directly to a boolean literal is redundant.",
        "Use `is True` / `is False`.",
        `Replaced \`${match[0].trim()}\` with \`${replacement.trim()}\`.`,
        [{ index, length: match[0].length, text: replacement }],
      );
    }

    for (const func of findPythonFunctions(masked)) {
      const defaults = findMutableDefaults(masked, func.start);
      if (defaults.length === 0) continue;

      const issueEdits: Edit[] = [];
      for (const parameter of defaults) {
        issueEdits.push({
          index: parameter.literalIndex,
          length: parameter.literal.length,
          text: "None",
        });
      }

      const alreadyGuarded = defaults.every((parameter) =>
        new RegExp(`if\\s+${parameter.name}\\s+is\\s+None`).test(
          code.slice(func.colon, pythonBlockEnd(code, func.colon)),
        ),
      );
      if (!alreadyGuarded) {
        const lineEnd = code.indexOf("\n", func.colon);
        const end = lineEnd === -1 ? code.length : lineEnd;
        const afterColon = code.slice(func.colon + 1, end);
        const defIndent = indentAt(code, lineStartAt(code, func.colon));
        const bodyIndent =
          afterColon.trim().length > 0
            ? `${defIndent}    `
            : (() => {
                const nextStart = end + 1;
                return /^[ \t]*/.exec(code.slice(nextStart))?.[0] ?? `${defIndent}    `;
              })();
        const inner = `${bodyIndent}    `;
        const guards = defaults
          .map(
            (parameter) =>
              `${bodyIndent}if ${parameter.name} is None:\n${inner}${parameter.name} = ${parameter.literal}`,
          )
          .join("\n");

        if (afterColon.trim().length > 0) {
          issueEdits.push({
            index: func.colon,
            length: end - func.colon,
            text: `:\n${guards}\n${bodyIndent}${afterColon.trim()}`,
          });
        } else {
          issueEdits.push({ index: end + 1, length: 0, text: `${guards}\n` });
        }
      }

      add(
        "py-mutable-default",
        "Mutable default argument",
        "warning",
        func.colon,
        `Mutable defaults such as \`${defaults[0].name}=${defaults[0].literal}\` are shared between calls.`,
        "Default to None and build the container inside the function.",
        `Replaced ${defaults.map((d) => `${d.name}=${d.literal}`).join(", ")} with None and injected body guards.`,
        issueEdits,
      );
    }
  }

  // 5. eval() neutralization.
  if (["js", "py", "ruby"].includes(family)) {
    for (const match of masked.matchAll(/\beval\s*\(/g)) {
      const index = match.index ?? 0;
      const open = index + match[0].length - 1;
      const close = findCallEnd(masked, open);
      if (close < 0) continue;
      const replacement = family === "js" ? "void 0" : family === "py" ? "None" : "nil";
      const note = `${comment} exorcised eval`;
      const issueEdits: Edit[] = [
        { index, length: close - index + 1, text: replacement },
      ];
      const noteEditForLine = noteOnce(index, note);
      if (noteEditForLine) issueEdits.push(noteEditForLine);
      add(
        "eval-invocation",
        "Forbidden eval()",
        "critical",
        index,
        "eval() executes arbitrary strings — a demonic injection vector.",
        "Use an explicit parser instead.",
        `Replaced eval(...) with ${replacement}.`,
        issueEdits,
      );
    }
  }

  // 6. Iteration guards for unbounded while loops.
  let guardNumber = 0;
  if (["js", "cpp", "java", "go", "rust", "brace", "php"].includes(family)) {
    for (const match of masked.matchAll(
      /\bwhile\s*\((?:true|1|[A-Za-z_$]\w*\s*>=\s*0)\)\s*\{/g,
    )) {
      const index = match.index ?? 0;
      const brace = masked.indexOf("{", index);
      const close = findMatchingBrace(masked, brace);
      if (close < 0 || masked.slice(brace + 1, close).includes("__necroGuard")) continue;
      const loopBody = masked.slice(brace + 1, close);
      if (/\b(?:break|exit|return)\b/.test(loopBody)) continue;
      const name = `__necroGuard${++guardNumber}`;
      const guardVar = family === "php" ? `$${name}` : name;
      const indent = indentAt(code, lineStartAt(code, index));
      const type =
        family === "go"
          ? `${guardVar} := 0`
          : family === "rust"
            ? `let mut ${guardVar} = 0;`
            : family === "js"
              ? `let ${guardVar} = 0;`
              : family === "php"
                ? `${guardVar} = 0;`
                : `int ${guardVar} = 0;`;
      const check =
        family === "go" || family === "rust"
          ? `if ${guardVar} > 10000 { break; }`
          : `if (++${guardVar} > 10000) break;`;
      add(
        "infinite-while",
        "Unbounded while loop",
        "critical",
        index,
        "An unguarded while loop can trap the ritual forever.",
        "Bound the loop with a finite iteration guard.",
        `Injected \`${type}\` and \`${check}\`.`,
        [
          { index: lineStartAt(code, index), length: 0, text: `${type}\n` },
          { index: brace + 1, length: 0, text: `\n${indent}    ${check}` },
        ],
      );
    }
  }
  if (family === "py" || family === "ruby" || family === "shell") {
    const loopPattern =
      family === "py"
        ? /\bwhile\s+(?:True|true|1|[A-Za-z_]\w*\s*>=\s*0)\s*:/g
        : /\bwhile\s+(?:true|1|[A-Za-z_]\w*\s*>=\s*0)\s*(?:do)?\s*:?/g;
    for (const match of masked.matchAll(loopPattern)) {
      const index = match.index ?? 0;
      const lineEnd = code.indexOf("\n", index);
      if (lineEnd === -1) continue;
      const colonIndex = code.indexOf(":", index);
      if (colonIndex < 0 || colonIndex > lineEnd) continue;
      // One-line bodies are left alone; injecting a guard before the colon
      // would change the meaning of the statement.
      if (code.slice(colonIndex + 1, lineEnd).trim().length > 0) continue;
      const indent = indentAt(code, lineStartAt(code, index));
      const bodyIndent = `${indent}    `;
      const blockEnd = pythonBlockEnd(code, colonIndex);
      const loopBody = code.slice(lineEnd, blockEnd);
      if (loopBody.includes("__necroGuard") || /\b(?:break|exit|return)\b/.test(loopBody)) continue;
      const name = `__necroGuard${++guardNumber}`;
      const declaration = family === "shell" ? `${name}=0` : `${name} = 0`;
      const increment =
        family === "shell" ? `${name}=$(( ${name} + 1 ))` : `${name} += 1`;
      const check =
        family === "shell"
          ? `if [ ${name} -gt 10000 ]; then break; fi`
          : `if ${name} > 10000: break`;
      add(
        "infinite-while",
        "Unbounded while loop",
        "critical",
        index,
        "An unguarded while loop can trap the ritual forever.",
        "Bound the loop with a finite iteration guard.",
        `Injected \`${declaration}\` and a 10,000 iteration break.`,
        [
          { index: lineStartAt(code, index), length: 0, text: `${declaration}\n` },
          {
            index: lineEnd + 1,
            length: 0,
            text: `${bodyIndent}${increment}\n${bodyIndent}${check}\n`,
          },
        ],
      );
    }
  }

  // 7. C/C++ / Java / Rust / Go structural hazards.
  if (["cpp", "brace", "java"].includes(family)) {
    for (const match of masked.matchAll(/\bint\s+(?:main|Main)\s*\([^)]*\)\s*\{/g)) {
      const index = match.index ?? 0;
      const brace = masked.indexOf("{", index);
      const close = findMatchingBrace(masked, brace);
      if (close < 0 || /\breturn\s+0\b/.test(masked.slice(brace + 1, close))) continue;
      const indent = indentAt(code, lineStartAt(code, index));
      add(
        "missing-return-zero",
        "Missing exit status",
        "warning",
        index,
        "int main() falls off the end without returning an exit status.",
        "Return 0 before the closing brace.",
        "Inserted `return 0;` before the closing brace of main().",
        [
          {
            index: close,
            length: 0,
            text: `${indent}    return 0; ${comment} exorcised missing return\n`,
          },
        ],
      );
    }
  }

  if (family === "cpp") {
    for (const match of masked.matchAll(
      /\b([A-Za-z_]\w*)\s*=\s*new\s+[\w:<>\[\]]+\s*\[[^\]]+\]/g,
    )) {
      const index = match.index ?? 0;
      const name = match[1];
      if (new RegExp(`delete\\s*\\[\\s*\\]\\s*${name}\\b`).test(masked)) continue;
      const open = enclosingFunctionBrace(masked, index);
      const close = open >= 0 ? findMatchingBrace(masked, open) : -1;
      const limit = close > index ? close : code.length;
      const returnMatch = /return\b/g.exec(masked.slice(index, limit));
      const insertAt = returnMatch ? index + returnMatch.index : limit;
      const indent = indentAt(code, lineStartAt(code, insertAt));
      add(
        "leaked-allocation",
        "Leaked array allocation",
        "warning",
        index,
        `\`new[]\` assigned to \`${name}\` is never released.`,
        "Pair it with delete[] before returning.",
        `Inserted \`delete[] ${name};\` before the return path.`,
        [
          {
            index: insertAt,
            length: 0,
            text: `${indent}    delete[] ${name}; ${comment} exorcised leaked allocation\n`,
          },
        ],
      );
    }
  }

  if (family === "java") {
    // String literals must stay visible here; maskCode() blanks them out.
    const javaSource = maskComments(code);
    for (const match of javaSource.matchAll(/\b([A-Za-z_]\w*)\s*==\s*"([^"]*)"/g)) {
      const index = match.index ?? 0;
      add(
        "java-reference-equality",
        "Reference equality on strings",
        "warning",
        index,
        "== compares object identity, not string contents.",
        "Use String.equals().",
        `Replaced \`${match[0].trim()}\` with \`"${match[2]}".equals(${match[1]})\`.`,
        [
          {
            index,
            length: match[0].length,
            text: `"${match[2]}".equals(${match[1]})`,
          },
        ],
      );
    }
    for (const match of javaSource.matchAll(/"([^"]*)"\s*==\s*([A-Za-z_]\w*)/g)) {
      const index = match.index ?? 0;
      add(
        "java-reference-equality",
        "Reference equality on strings",
        "warning",
        index,
        "== compares object identity, not string contents.",
        "Use String.equals().",
        `Replaced \`${match[0].trim()}\` with \`"${match[1]}".equals(${match[2]})\`.`,
        [
          {
            index,
            length: match[0].length,
            text: `"${match[1]}".equals(${match[2]})`,
          },
        ],
      );
    }
  }

  if (languageId === "csharp") {
    const csSource = maskComments(code);
    const rules = [
      {
        pattern: /\b([A-Za-z_]\w*)\s*==\s*"([^"]*)"/g,
        replacement: (name: string, literal: string) => `string.Equals(${name}, "${literal}")`,
      },
      {
        pattern: /"([^"]*)"\s*==\s*([A-Za-z_]\w*)/g,
        replacement: (literal: string, name: string) => `string.Equals("${literal}", ${name})`,
      },
    ];
    for (const rule of rules) {
      for (const match of csSource.matchAll(rule.pattern)) {
        const index = match.index ?? 0;
        const replacement = rule.replacement(match[1], match[2]);
        add(
          "csharp-reference-equality",
          "Reference equality on strings",
          "warning",
          index,
          "== compares object references, not string contents.",
          "Use string.Equals().",
          `Replaced \`${match[0].trim()}\` with \`${replacement}\`.`,
          [{ index, length: match[0].length, text: replacement }],
        );
      }
    }
  }

  if (family === "go") {
    for (const match of masked.matchAll(/\bvar\s+([A-Za-z_]\w*)\s+(map\[[^\]]+\][\w.]*)/g)) {
      const index = match.index ?? 0;
      const name = match[1];
      const mapType = match[2];
      if (new RegExp(`${name}\\s*:?=\\s*make\\s*\\(`).test(masked)) continue;
      const note = `${comment} exorcised nil map`;
      const issueEdits: Edit[] = [
        { index, length: match[0].length, text: `${name} := make(${mapType})` },
      ];
      const noteEditForLine = noteOnce(index, note);
      if (noteEditForLine) issueEdits.push(noteEditForLine);
      add(
        "go-nil-map",
        "Uninitialised Go map",
        "critical",
        index,
        "A nil map panics on write.",
        "Initialise it with make().",
        `Replaced \`${match[0].trim()}\` with \`${name} := make(${mapType})\`.`,
        issueEdits,
      );
    }
  }

  if (family === "rust") {
    const pushTargets = new Set<string>();
    for (const match of masked.matchAll(/\blet\s+([A-Za-z_]\w*)\s*=\s*vec!/g)) {
      pushTargets.add(match[1]);
    }
    for (const name of pushTargets) {
      if (!new RegExp(`\\b${name}\\s*\\.\\s*push\\s*\\(`).test(masked)) continue;
      const match = new RegExp(`\\blet\\s+${name}\\s*=\\s*vec!`).exec(masked);
      if (!match) continue;
      const index = match.index ?? 0;
      add(
        "rust-immutable-vec",
        "Immutable vector mutated",
        "critical",
        index,
        `\`${name}\` is declared immutable but .push() mutates it.`,
        "Declare the binding with `mut`.",
        `Upgraded \`let ${name}\` to \`let mut ${name}\`.`,
        [{ index, length: 3, text: "let mut" }],
      );
    }

    const handled = new Set(pushTargets);
    for (const match of masked.matchAll(/\blet\s+(?!mut\s)([A-Za-z_]\w*)\s*=\s*([^;\n]+)/g)) {
      const name = match[1];
      const index = match.index ?? 0;
      if (handled.has(name)) continue;
      const mutation = new RegExp(
        `\\b${name}\\s*(?:\\.\\s*(?:push|insert|remove|clear|pop|sort|reverse)\\s*\\(|(?:\\+|-|\\*|/)?=\\s*(?!=))`,
      );
      // Search only AFTER the declaration: `let x = 1` otherwise matches its
      // own initializer and adds a needless `mut` (unused_mut warnings).
      const declarationEnd = masked.indexOf(";", index);
      const searchArea =
        declarationEnd === -1
          ? masked.slice(index + match[0].length)
          : masked.slice(declarationEnd + 1);
      if (!mutation.test(searchArea)) continue;
      handled.add(name);
      add(
        "rust-immutable-mutation",
        "Immutable binding mutated",
        "critical",
        index,
        `\`${name}\` is declared immutable but is mutated later.`,
        "Declare the binding with `mut`.",
        `Upgraded \`let ${name}\` to \`let mut ${name}\`.`,
        [{ index, length: 3, text: "let mut" }],
      );
    }
  }

  return { issues, edits };
}

/**
 * Full-file built-in exorcism. Works identically with one line or 1,000+ and
 * with or without an API sigil. Every detected, auto-repaired curse is counted
 * as Silenced; only curses still present after repair count as Residual.
 */
export function exorciseArtifact(
  input: string,
  languageId = "javascript",
): ExorcismReport {
  const original = normalize(input);

  // The masker / generic regex fixer remains the foundation.
  const base = exorciseCode(original, languageId);

  // Findings describe the artifact the user submitted.
  const originalScan = scanForIssues(original, languageId);
  const findings = dedupeFindings([
    ...base.findings,
    ...originalScan.issues.map(toFinding),
  ]);

  // Edits are computed against the exact string they will be applied to.
  const baseScan = scanForIssues(base.fixed, languageId);
  const fixed = applyEdits(base.fixed, baseScan.edits);

  // Re-scan the purified artifact — residual is what is really left behind.
  const finalScan = scanForIssues(fixed, languageId);
  const remaining = dedupeFindings([
    ...analyzeCode(fixed, languageId),
    ...finalScan.issues.map(toFinding),
  ]);
  const remainingKeys = new Set(remaining.map(findingKey));
  const remainingIdLines = new Set(remaining.map((f) => `${f.id}:${f.line}`));

  const appliedFixes = dedupeFixes([
    ...base.appliedFixes.filter((fix) => !remainingIdLines.has(`${fix.id}:${fix.line}`)),
    ...baseScan.issues
      .filter((issue) => !remainingKeys.has(findingKey(issue)))
      .map((issue): AppliedFix => ({
        id: issue.id,
        title: issue.title,
        line: issue.line,
        description: issue.description,
      })),
  ]);

  const summary: ExorcismSummary = {
    detected: findings.length,
    fixed: appliedFixes.length,
    unresolved: remaining.length,
    lines: original.length === 0 ? 0 : original.split("\n").length,
    chars: original.length,
    critical: findings.filter((finding) => finding.severity === "critical").length,
    warning: findings.filter((finding) => finding.severity === "warning").length,
    info: findings.filter((finding) => finding.severity === "info").length,
    healthBefore: healthScore(findings),
    healthAfter: healthScore(remaining),
  };

  return {
    original,
    fixed,
    findings,
    appliedFixes,
    remaining,
    summary,
  };
}

/** Backward-compatible Python-only view used by older callers/tests. */
export function purifyPythonHeuristics(code: string): PythonPurification {
  const report = exorciseArtifact(code, "python");
  return {
    code: report.fixed,
    fixes: report.appliedFixes.filter((fix) => PY_FIX_IDS.has(fix.id)),
  };
}
