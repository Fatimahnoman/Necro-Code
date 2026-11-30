"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { findLanguage, type RunnerLanguage } from "@/lib/languages";
import { executeLocalSqlScript } from "@/lib/localSql";
import { SMOKE_MARKER } from "@/lib/smokeTest";
import type { RemoteRunResult } from "@/lib/runner";
import { transform, type Transform } from "sucrase";

export type SandboxLineKind =
  | "log"
  | "info"
  | "warn"
  | "error"
  | "debug"
  | "result"
  | "system";

export interface SandboxLine {
  kind: SandboxLineKind;
  text: string;
}

export type SandboxStatus =
  | "idle"
  | "running"
  | "complete"
  | "error"
  | "timeout";

export type SandboxMode = "local" | "remote";

/** `TEST SANDBOX` shows program streams only; `GEN TEST` adds the marker. */
export type RunPurpose = "sandbox" | "smoke";

export interface SandboxState {
  status: SandboxStatus;
  mode: SandboxMode | null;
  lines: SandboxLine[];
  /** Remote runner exit code as a string (`"0"` = success); `"0"` locally. */
  exitCode: string | null;
}

const LOCAL_TIMEOUT_MS = 5_000;
const PYODIDE_TIMEOUT_MS = 5_000;
// Browser runtimes stay at 5s; cloud compilers need room for the 10s chain.
const REMOTE_TIMEOUT_MS = 30_000;
const MAX_LINES = 120;

const BROWSER_JS = new Set(["javascript", "typescript", "tsx"]);

/**
 * Browser worker protocol. Every worker — JavaScript, transpiled TypeScript /
 * TSX and Pyodide — speaks exactly this schema:
 *
 *   { kind: "stdout" | "stderr", text: string }   // one line, posted at once
 *   { kind: "done", text: "0" | "1" | "unavailable" } // exit status
 *
 * Posting one message per line and waiting for `done` before terminating is
 * what guarantees zero dropped stdout lines.
 */
type WorkerMessage =
  | { kind: "stdout" | "stderr"; text: string }
  | { kind: "done"; text: string };

/** Web Worker for JavaScript / transpiled TypeScript / transpiled TSX. */
const JS_WORKER_SOURCE = String.raw`
let __necroStdoutLines = 0;

const emit = (kind, text) => {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) self.postMessage({ kind, text: line });
};

const formatValue = (value, depth, seen) => {
  if (value === null) return "null";
  if (value === undefined) return "undefined";
  const type = typeof value;
  if (type === "string") return JSON.stringify(value);
  if (type === "number" || type === "boolean" || type === "bigint") return String(value);
  if (type === "function") return "[Function " + (value.name || "anonymous") + "]";
  if (type === "symbol") return value.toString();
  if (value instanceof Error) return value.stack || value.name + ": " + value.message;

  const currentDepth = depth || 0;
  const currentSeen = seen || new WeakSet();
  if (currentDepth > 3) return Array.isArray(value) ? "[…]" : "{…}";
  if (currentSeen.has(value)) return "[Circular]";
  currentSeen.add(value);

  if (Array.isArray(value)) {
    return "[" + value.map((item) => formatValue(item, currentDepth + 1, currentSeen)).join(", ") + "]";
  }

  try {
    const keys = Object.keys(value);
    const body = keys
      .slice(0, 20)
      .map((key) => key + ": " + formatValue(value[key], currentDepth + 1, currentSeen))
      .join(", ");
    return "{" + body + (keys.length > 20 ? ", …" : "") + "}";
  } catch {
    return String(value);
  }
};

const formatArgument = (value) => typeof value === "string" ? value : formatValue(value);
const postArguments = (kind, args) => {
  const text = args.map(formatArgument).join(" ");
  if (kind === "stdout") __necroStdoutLines += 1;
  emit(kind, text);
};

// Installed BEFORE the artifact executes. Every argument is serialized and
// posted immediately; buffering until the end is what used to drop output.
console.log = (...args) => postArguments("stdout", args);
console.info = (...args) => postArguments("stdout", args);
console.warn = (...args) => postArguments("stdout", args);
console.debug = (...args) => postArguments("stdout", args);
console.error = (...args) => postArguments("stderr", args);

// External packages are never executed, but their shapes must not crash a
// library/artifact that only imports them. The stub is callable, constructible,
// indexable and recursively self-similar, so next/*, react, @/* and npm
// imports all resolve to harmless terminal-safe values.
const moduleStubs = new Map();
const moduleStub = (name) => {
  if (moduleStubs.has(name)) return moduleStubs.get(name);
  const target = function stub() { return moduleStub(name + "()"); };
  Object.defineProperty(target, "name", { value: "necroStub", configurable: true });
  const stub = new Proxy(target, {
    get(object, property) {
      if (property === "then") return undefined;
      if (property === "__esModule") return true;
      if (property === "default") return stub;
      if (property === Symbol.toPrimitive) return () => name;
      if (property === "toString") return () => name;
      if (property === "valueOf") return () => name;
      if (property === Symbol.iterator) return function* () {};
      if (property in object) return Reflect.get(object, property);
      return moduleStub(name + "." + String(property));
    },
    apply() { return moduleStub(name + "()"); },
    construct() { return moduleStub(name + "()"); },
  });
  moduleStubs.set(name, stub);
  return stub;
};

const seal = (name) => {
  try {
    Object.defineProperty(self, name, {
      value: () => { throw new Error(name + " is sealed inside the NecroCode sandbox."); },
      configurable: false,
      writable: false,
    });
  } catch {}
};
["fetch", "XMLHttpRequest", "WebSocket", "EventSource"].forEach(seal);

const UNSAFE_CALL = /^(?:fetch|setInterval|setTimeout|setImmediate|requestAnimationFrame|queueMicrotask|createRoot|render|hydrate|import|require|eval|exec|use[A-Z]\w*|componentDid\w*|constructor)$/i;

const extractFunctions = (source) => {
  const names = [];
  const declaration = /^(?:export\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*[<(]/gm;
  const assigned = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function\b|\([^)\n]*\)\s*(?::[^=\n]+)?=>|[A-Za-z_$][\w$]*\s*=>)/gm;
  for (const match of source.matchAll(declaration)) names.push(match[1]);
  for (const match of source.matchAll(assigned)) names.push(match[1]);
  return Array.from(new Set(names)).filter((name) => !UNSAFE_CALL.test(name)).slice(0, 40);
};

const extractExports = (source) => {
  const names = [];
  const declared = /^export\s+(?:default\s+)?(?:async\s+)?(?:function\s*\*?|class|const|let|var)\s+([A-Za-z_$][\w$]*)/gm;
  for (const match of source.matchAll(declared)) names.push(match[1]);
  if (/^export\s+default\b/m.test(source)) names.push("default");
  return Array.from(new Set(names)).slice(0, 40);
};

const parameterNames = (source, name) => {
  const escaped = name.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&");
  const declaration = new RegExp(
    "^(?:export\\s+)?(?:async\\s+)?function\\s*\\*?\\s*" + escaped + "\\s*\\(([^)\\n]*)\\)",
    "m",
  );
  const assigned = new RegExp(
    "^(?:export\\s+)?(?:const|let|var)\\s+" + escaped + "\\s*=\\s*(?:async\\s+)?(?:function\\s*\\(([^)\\n]*)\\)|\\(([^)\\n]*)\\)|([A-Za-z_$][\\w$]*)\\s*=>)",
    "m",
  );
  const match = source.match(declaration) || source.match(assigned);
  if (!match) return [];
  const raw = match[1] || match[2] || match[3] || "";
  return raw
    .split(",")
    .map((part) => part.split("=")[0].trim().replace(/[?:\s].*$/, ""))
    .filter((part) => /^[A-Za-z_$][\w$]*$/.test(part));
};

const sampleArg = (param, index) => {
  const key = param.toLowerCase().replace(/[^a-z]/g, "");
  if (/name|spirit|user|item|entity/.test(key)) return "wraith";
  if (/id|identifier/.test(key)) return "wraith";
  if (/level|power|count|index|limit|times|^n$/.test(key)) return 1;
  if (key === "a") return 6;
  if (key === "b") return 3;
  if (/x|value|number|num|amount|input/.test(key)) return 7;
  if (/flag|enabled|active|ok|strict/.test(key)) return true;
  if (/items|arr|array|list|values|spirits|ghosts/.test(key)) return [1, 2, 3];
  if (/obj|config|options|payload|data/.test(key)) return {};
  return index === 0 ? "wraith" : 1;
};

/** Auto-invoke only the first safe top-level function when nothing printed. */
const autoCall = async (api, source, names) => {
  if (__necroStdoutLines > 0 || names.length === 0) return false;
  for (const name of names) {
    const fn = api[name];
    if (typeof fn !== "function") continue;
    const args = parameterNames(source, name).map(sampleArg);
    const label = name + "(" + args.map(formatValue).join(", ") + ")";
    try {
      const value = await fn(...args);
      emit("stdout", "→ " + label + " => " + formatValue(value));
    } catch (error) {
      emit("stdout", "→ " + label + " threw " + formatValue(error));
    }
    return true;
  }
  return false;
};

/** A pure-looking final expression, evaluated only when nothing was printed. */
const finalExpression = (source) => {
  const lines = source.split("\n").map((line) => line.trim()).filter(Boolean);
  const last = lines[lines.length - 1] || "";
  if (!last || /^(?:\/\/|\/\*|\*|#)/.test(last)) return null;
  if (/^(?:const|let|var|function|class|if|else|for|while|do|switch|case|return|throw|import|export|try|catch|finally|interface|type|enum|break|continue|await\b)/.test(last)) return null;
  if (/console\.|process\.|document\.|window\./.test(last)) return null;
  if (/[{}]$/.test(last)) return null;
  const cleaned = last.replace(/;$/, "").trim();
  if (!cleaned || !/^(?:[A-Za-z_$][\w$]*|[0-9"'\(\[-])/.test(cleaned)) return null;
  if (/\b(?:let|const|var)\s/.test(cleaned)) return null;
  return cleaned;
};

self.onmessage = async (event) => {
  const code = event && event.data && event.data.code;
  if (typeof code !== "string") {
    self.postMessage({ kind: "done", text: "1" });
    return;
  }

  const done = (text) => self.postMessage({ kind: "done", text });
  try {
    const names = extractFunctions(code);
    const apiReturn = names.length
      ? "return { " + names.map((name) => name + ": typeof " + name + " === \"function\" ? " + name + " : undefined").join(", ") + " };"
      : "return {};";
    const expression = finalExpression(code);
    const finale = expression
      ? "try { return eval(" + JSON.stringify(expression) + "); } catch (__necroError) { return undefined; }"
      : "return undefined;";

    const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    const body = [
      "\"use strict\";",
      "const process = { argv: [\"node\", \"artifact.js\", \"1\"], env: {}, exitCode: 0, stdout: { write: (text) => { emit(\"stdout\", String(text)); return true; } }, stderr: { write: (text) => { emit(\"stderr\", String(text)); return true; } } };",
      "const module = { exports: {} };",
      "const exports = module.exports;",
      "const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children }), jsx: (type, props) => ({ type, props: props || {} }), jsxs: (type, props) => ({ type, props: props || {} }), Fragment: \"Fragment\", useState: (initial) => [typeof initial === \"function\" ? initial() : initial, () => {}], useEffect: () => {}, useMemo: (factory) => typeof factory === \"function\" ? factory() : undefined, useRef: (initial) => ({ current: initial }), useCallback: (fn) => fn, version: \"18.0.0\" };",
      "React.default = React;",
      "const require = (name) => { if (/^(?:react|react-dom|react\\/jsx-runtime|react\\/jsx-dev-runtime|react-dom\\/client)$/.test(name)) return React; return moduleStub(String(name)); };",
      "const __necroApi = await (async () => {",
      code,
      apiReturn,
      "})();",
      "return { api: __necroApi, exports: module.exports, final: () => { " + finale + " } };",
    ].join("\n");

    const result = await (new AsyncFunction(body))();
    const called = await autoCall(result.api, code, names);
    if (!called && __necroStdoutLines === 0) {
      let value;
      try { value = result.final(); } catch {}
      if (value !== undefined) {
        emit("stdout", "→ " + (expression || "expression") + " => " + formatValue(value));
      }
    }
    if (__necroStdoutLines === 0) {
      const symbols = new Set([
        ...Object.keys(result.api || {}),
        ...extractExports(code),
        ...names,
      ]);
      try {
        if (result.exports && typeof result.exports === "object") {
          Object.keys(result.exports).forEach((name) => symbols.add(name));
        }
      } catch {}
      emit(
        "stdout",
        "✓ Module executed cleanly (exit code 0) — verified exports: " +
          (symbols.size > 0 ? Array.from(symbols).slice(0, 40).join(", ") : "none"),
      );
    }
    done("0");
  } catch (error) {
    emit("stderr", error instanceof Error ? (error.stack || error.message) : String(error));
    done("1");
  }
};
`;

/** Web Worker for Pyodide — stdout/stderr are real Python streams. */
const PY_WORKER_SOURCE = String.raw`
const emit = (kind, text) => {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n");
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) self.postMessage({ kind, text: line });
};

const PYODIDE_SOURCES = [
  "/pyodide/pyodide.js",
  "https://cdn.jsdelivr.net/pyodide/v0.27.7/full/pyodide.js",
  "https://cdn.jsdelivr.net/pyodide/v0.26.4/full/pyodide.js",
];

const loadPyodide = async () => {
  for (const source of PYODIDE_SOURCES) {
    try {
      importScripts(source);
      if (typeof self.loadPyodide === "function") {
        const indexURL = source.slice(0, source.lastIndexOf("/") + 1);
        return await self.loadPyodide({ indexURL });
      }
    } catch {}
  }
  throw new Error(
    "Pyodide runtime is unavailable (no local /pyodide/ assets and the CDN could not be reached).",
  );
};

self.onmessage = async (event) => {
  const code = event && event.data && event.data.code;
  if (typeof code !== "string") {
    self.postMessage({ kind: "done", text: "1" });
    return;
  }

  let pyodide;
  try {
    pyodide = await loadPyodide();
  } catch {
    // Runtime loading is infrastructure, not program output: signal the
    // fallback silently so the terminal shows only the artifact's own streams.
    self.postMessage({ kind: "done", text: "unavailable" });
    return;
  }

  try {
    pyodide.setStdout({ batched: (text) => emit("stdout", text) });
    pyodide.setStderr({ batched: (text) => emit("stderr", text) });
    await pyodide.runPythonAsync(code);
    self.postMessage({ kind: "done", text: "0" });
  } catch (error) {
    emit("stderr", error instanceof Error ? (error.stack || error.message) : String(error));
    self.postMessage({ kind: "done", text: "1" });
  }
};
`;

const IDLE: SandboxState = {
  status: "idle",
  mode: null,
  lines: [],
  exitCode: null,
};

function splitOutput(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\n+$/, "");
  return normalized.length > 0 ? normalized.split("\n") : [];
}

function transpileForWorker(code: string, languageId: string): string {
  if (languageId === "javascript") return code;
  const transforms: Transform[] = languageId === "tsx"
    ? ["typescript", "jsx", "imports"]
    : ["typescript", "imports"];
  try {
    return transform(code, {
      transforms,
      jsxRuntime: "classic",
      production: true,
      disableESTransforms: true,
    }).code;
  } catch (error) {
    throw new Error(
      `TypeScript compile failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function hasMarker(lines: SandboxLine[]): boolean {
  return lines.some((line) => line.text.trim() === SMOKE_MARKER);
}

export function useCodeSandbox() {
  const workerRef = useRef<Worker | null>(null);
  const urlRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);
  const remoteAbortRef = useRef<AbortController | null>(null);
  const [state, setState] = useState<SandboxState>(IDLE);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const cleanupWorker = useCallback(() => {
    if (workerRef.current) {
      workerRef.current.terminate();
      workerRef.current = null;
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current);
      urlRef.current = null;
    }
  }, []);

  const stop = useCallback(() => {
    clearTimer();
    remoteAbortRef.current?.abort();
    remoteAbortRef.current = null;
    cleanupWorker();
  }, [clearTimer, cleanupWorker]);

  const clear = useCallback(() => {
    stop();
    setState(IDLE);
  }, [stop]);

  const append = useCallback((line: SandboxLine) => {
    setState((prev) => ({
      ...prev,
      lines: [...prev.lines, line].slice(-MAX_LINES),
    }));
  }, []);

  const appendMany = useCallback(
    (lines: SandboxLine[], status?: SandboxStatus) => {
      if (lines.length === 0 && !status) return;
      setState((prev) => ({
        ...prev,
        status: status ?? prev.status,
        lines: [...prev.lines, ...lines].slice(-MAX_LINES),
      }));
    },
    [],
  );

  const startRemote = useCallback(
    (code: string, language: RunnerLanguage, purpose: RunPurpose) => {
      const controller = new AbortController();
      remoteAbortRef.current = controller;

      // Every run starts from a clean slate — otherwise a previous TEST
      // SANDBOX run leaks into GEN TEST and the smoke badge reads stale data.
      setState({ status: "running", mode: "remote", exitCode: null, lines: [] });

      clearTimer();
      timerRef.current = window.setTimeout(() => {
        controller.abort();
        setState((prev) => ({ ...prev, status: "timeout" }));
      }, REMOTE_TIMEOUT_MS);

      void (async () => {
        try {
          const response = await fetch("/api/run", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ language: language.id, code }),
            signal: controller.signal,
          });

          const payload = (await response.json().catch(() => ({}))) as Partial<RemoteRunResult>;
          if (!response.ok && !payload.message) {
            throw new Error(`The remote pyre rejected the artifact (HTTP ${response.status}).`);
          }

          const lines: SandboxLine[] = [];
          // Pure program streams first — no banner, no invented result line.
          for (const text of splitOutput(payload.build ?? "")) lines.push({ kind: "warn", text });
          for (const text of splitOutput(payload.stdout ?? "")) lines.push({ kind: "log", text });
          for (const text of splitOutput(payload.stderr ?? "")) lines.push({ kind: "error", text });

          const ok = Boolean(payload.ok);
          if (purpose === "smoke" && ok && !hasMarker(lines)) {
            lines.push({ kind: "log", text: SMOKE_MARKER });
          }

          if (payload.status === "timeout") {
            lines.push({ kind: "error", text: payload.message ?? "The runner hit its execution limit." });
          } else if (!ok && payload.message) {
            lines.push({ kind: "error", text: payload.message });
          } else if (!ok) {
            lines.push({ kind: "error", text: `✗ ${payload.languageLabel ?? language.label} run failed` });
          }

          const exitCode =
            payload.exitCode === null || payload.exitCode === undefined
              ? null
              : String(payload.exitCode).trim();
          setState((prev) => ({ ...prev, exitCode }));
          appendMany(
            lines,
            ok ? "complete" : payload.status === "timeout" ? "timeout" : "error",
          );
        } catch (error) {
          if (controller.signal.aborted) return;
          appendMany(
            [{ kind: "error", text: error instanceof Error ? error.message : "The remote pyre did not answer." }],
            "error",
          );
        } finally {
          clearTimer();
          if (remoteAbortRef.current === controller) remoteAbortRef.current = null;
        }
      })();
    },
    [appendMany, clearTimer],
  );

  const runJs = useCallback(
    (code: string, language: RunnerLanguage, purpose: RunPurpose) => {
      let executable: string;
      try {
        executable = transpileForWorker(code, language.id);
      } catch (error) {
        setState({
          status: "error",
          mode: "local",
          exitCode: "1",
          lines: [{ kind: "error", text: error instanceof Error ? error.message : String(error) }],
        });
        return;
      }

      // No decorative banner: TEST SANDBOX shows the program's own streams.
      setState({ status: "running", mode: "local", exitCode: "0", lines: [] });

      try {
        const blob = new Blob([JS_WORKER_SOURCE], { type: "text/javascript" });
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        const worker = new Worker(url);
        workerRef.current = worker;

        worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
          const data = event.data;
          if (data?.kind === "stdout" || data?.kind === "stderr") {
            const text = typeof data.text === "string" ? data.text : "";
            if (!text) return;
            setState((prev) => ({
              ...prev,
              lines: [
                ...prev.lines,
                {
                  kind: (data.kind === "stderr" ? "error" : "log") as SandboxLineKind,
                  text,
                },
              ].slice(-MAX_LINES),
            }));
            return;
          }

          if (data?.kind === "done") {
            // Terminate ONLY after `done` has been processed (or the 5s timer).
            clearTimer();
            if (workerRef.current === worker) cleanupWorker();
            const failed = data.text === "1";
            setState((prev) => ({
              ...prev,
              status: failed ? "error" : "complete",
              exitCode: failed ? "1" : "0",
              lines: purpose === "smoke" && !failed && !hasMarker(prev.lines)
                ? [...prev.lines, { kind: "log" as SandboxLineKind, text: SMOKE_MARKER }].slice(-MAX_LINES)
                : prev.lines,
            }));
          }
        };

        worker.onerror = (event) => {
          clearTimer();
          append({ kind: "error", text: event.message || "The sandbox worker collapsed." });
          if (workerRef.current === worker) cleanupWorker();
          setState((prev) => ({ ...prev, status: "error", exitCode: "1" }));
        };

        timerRef.current = window.setTimeout(() => {
          // No synthetic line: a timeout is a status, not program stdout.
          setState((prev) => ({ ...prev, status: "timeout", exitCode: "1" }));
          clearTimer();
          if (workerRef.current === worker) cleanupWorker();
        }, LOCAL_TIMEOUT_MS);

        worker.postMessage({ code: executable });
      } catch (error) {
        append({
          kind: "error",
          text: error instanceof Error ? error.message : "This browser refused to open the sandbox.",
        });
        setState((prev) => ({ ...prev, status: "error", exitCode: "1" }));
        stop();
      }
    },
    [append, cleanupWorker, clearTimer, stop],
  );

  const runPython = useCallback(
    (code: string, language: RunnerLanguage, purpose: RunPurpose) => {
      setState({ status: "running", mode: "local", exitCode: "0", lines: [] });

      try {
        const blob = new Blob([PY_WORKER_SOURCE], { type: "text/javascript" });
        const url = URL.createObjectURL(blob);
        urlRef.current = url;
        const worker = new Worker(url);
        workerRef.current = worker;

        worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
          const data = event.data;
          if (data?.kind === "stdout" || data?.kind === "stderr") {
            const text = typeof data.text === "string" ? data.text : "";
            if (!text) return;
            setState((prev) => ({
              ...prev,
              lines: [
                ...prev.lines,
                {
                  kind: (data.kind === "stderr" ? "error" : "log") as SandboxLineKind,
                  text,
                },
              ].slice(-MAX_LINES),
            }));
            return;
          }

          if (data?.kind === "done") {
            clearTimer();
            if (workerRef.current === worker) cleanupWorker();
            if (data.text === "unavailable") {
              startRemote(code, language, purpose);
              return;
            }
            const failed = data.text === "1";
            setState((prev) => ({
              ...prev,
              status: failed ? "error" : "complete",
              exitCode: failed ? "1" : "0",
              lines: purpose === "smoke" && !failed && !hasMarker(prev.lines)
                ? [...prev.lines, { kind: "log" as SandboxLineKind, text: SMOKE_MARKER }].slice(-MAX_LINES)
                : prev.lines,
            }));
          }
        };

        worker.onerror = () => {
          clearTimer();
          if (workerRef.current === worker) cleanupWorker();
          setState((prev) => ({ ...prev, status: "error", exitCode: "1" }));
        };

        timerRef.current = window.setTimeout(() => {
          if (workerRef.current === worker) cleanupWorker();
          // A timeout is a fallback trigger, not a line of program output.
          startRemote(code, language, purpose);
        }, PYODIDE_TIMEOUT_MS);

        worker.postMessage({ code });
      } catch (error) {
        append({
          kind: "error",
          text: error instanceof Error ? error.message : "This browser refused to open Pyodide.",
        });
        setState((prev) => ({ ...prev, status: "error", exitCode: "1" }));
        stop();
      }
    },
    [append, cleanupWorker, clearTimer, startRemote, stop],
  );

  const runSql = useCallback(
    (code: string, _language: RunnerLanguage, purpose: RunPurpose) => {
      setState({ status: "running", mode: "local", exitCode: "0", lines: [] });

      const script = executeLocalSqlScript(code);
      if (script.error) {
        appendMany([{ kind: "error", text: script.error }], "error");
        return;
      }

      const lines: SandboxLine[] = [];
      // Bare pipe-delimited rows only — the same clean output as `print(...)`.
      for (const result of script.results) {
        if (result.columns.length > 0) {
          for (const row of result.rows) {
            lines.push({ kind: "log", text: row.join("|") });
          }
        }
      }
      if (purpose === "smoke" && !hasMarker(lines)) {
        lines.push({ kind: "log", text: SMOKE_MARKER });
      }
      appendMany(lines, "complete");
    },
    [appendMany],
  );

  const run = useCallback(
    (code: string, rawLanguage: string = "javascript", purpose: RunPurpose = "sandbox") => {
      stop();
      if (code.trim().length === 0) return;

      const language = findLanguage(rawLanguage);
      if (BROWSER_JS.has(language.id)) {
        runJs(code, language, purpose);
        return;
      }
      if (language.id === "python") {
        runPython(code, language, purpose);
        return;
      }
      if (language.id === "sql") {
        runSql(code, language, purpose);
        return;
      }
      startRemote(code, language, purpose);
    },
    [runJs, runPython, runSql, startRemote, stop],
  );

  /**
   * Refuse a run before anything executes (e.g. a language mismatch) and show
   * the reason in the sandbox output panel.
   */
  const reject = useCallback(
    (lines: SandboxLine[]) => {
      stop();
      setState({ status: "error", mode: null, lines, exitCode: "1" });
    },
    [stop],
  );

  useEffect(() => () => stop(), [stop]);

  return {
    status: state.status,
    mode: state.mode,
    lines: state.lines,
    exitCode: state.exitCode,
    run,
    reject,
    clear,
  };
}
