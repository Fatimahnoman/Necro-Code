/**
 * GitHub target parsing shared by the Spellbook (client) and `/api/github`.
 * Pure and dependency-free — no network calls happen here.
 *
 * Accepted inputs (scheme optional, query/hash ignored):
 *   https://github.com/<owner>/<repo>
 *   https://github.com/<owner>/<repo>/tree/<branch>/<dir>
 *   https://github.com/<owner>/<repo>/blob/<branch>/<path>
 *   https://github.com/<owner>/<repo>/raw/<branch>/<path>
 *   https://raw.githubusercontent.com/<owner>/<repo>/<branch>/<path>
 */

import type { LanguageId } from "@/lib/languages";

export interface GitHubFileRef {
  owner: string;
  repo: string;
  ref: string;
  /** Repo-relative path, e.g. `src/lib/cache.js`. */
  path: string;
  /** Last path segment, e.g. `cache.js`. */
  filename: string;
  /** The only URL the server is allowed to fetch. */
  rawUrl: string;
  /**
   * Set when the branch/path split is ambiguous (branch names may contain
   * `/`). The server resolves the exact file through the Contents API.
   */
  ambiguousSegments?: string[];
}

/** A repository root or folder; the server selects the best source file. */
export interface GitHubDirectoryRef {
  owner: string;
  repo: string;
  /** Empty means "use the repository's default branch". */
  ref: string;
  /** Repo-relative folder path; empty means the repository root. */
  path: string;
}

export type GitHubLocation =
  | { kind: "file"; file: GitHubFileRef }
  | { kind: "directory"; directory: GitHubDirectoryRef };

/** `POST /api/github` success body. */
export interface GitHubSummonSuccess {
  ok: true;
  code: string;
  owner: string;
  repo: string;
  ref: string;
  path: string;
  filename: string;
  /** Detected from the file extension; `null` when unknown. */
  language: LanguageId | null;
  lines: number;
}

/** `POST /api/github` error body. */
export interface GitHubSummonFailure {
  ok: false;
  message: string;
}

export type GitHubSummonResponse = GitHubSummonSuccess | GitHubSummonFailure;

export type GitHubParseResult =
  | { ok: true; location: GitHubLocation }
  | { ok: false; message: string };

/** Legacy file-only result, kept for callers that still expect `.file`. */
export type GitHubFileParseResult =
  | { ok: true; file: GitHubFileRef }
  | { ok: false; message: string };

const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const MAX_URL_CHARS = 2_048;

function decodeSegment(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

function invalidSegment(value: string): boolean {
  return value === "." || value === ".." || /[\\/\u0000-\u001f]/.test(value);
}

function decodeSegments(parts: string[]): string[] | null {
  const decoded: string[] = [];
  for (const part of parts) {
    const value = decodeSegment(part);
    if (value === null || invalidSegment(value)) return null;
    decoded.push(value);
  }
  return decoded;
}

function encodedPath(parts: string[]): string {
  return parts.map((part) => encodeURIComponent(part)).join("/");
}

export function parseGitHubUrl(input: string): GitHubParseResult {
  const trimmed = input.trim();
  if (trimmed.length === 0) {
    return { ok: false, message: "Paste a public GitHub repository, folder, file, or raw URL." };
  }
  if (trimmed.length > MAX_URL_CHARS) {
    return { ok: false, message: "That URL is too long." };
  }

  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return { ok: false, message: "That is not a valid URL." };
  }

  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return { ok: false, message: "Only http(s) GitHub URLs are supported." };
  }
  if (url.username || url.password || url.port) {
    return { ok: false, message: "URLs with credentials or ports are not allowed." };
  }

  const host = url.hostname.toLowerCase();
  const segments = url.pathname.split("/").filter((part) => part.length > 0);

  if (host !== "github.com" && host !== "www.github.com" && host !== "raw.githubusercontent.com") {
    return {
      ok: false,
      message: "Only github.com and raw.githubusercontent.com URLs are supported.",
    };
  }
  if (segments.length < 2) {
    return { ok: false, message: "The URL must include an owner and a repository." };
  }

  const owner = decodeSegment(segments[0]);
  const repo = decodeSegment(segments[1]);
  if (
    owner === null || repo === null ||
    !OWNER_RE.test(owner) || !REPO_RE.test(repo) ||
    repo === "." || repo === ".."
  ) {
    return { ok: false, message: "The owner or repository name is invalid." };
  }

  const rest = decodeSegments(segments.slice(2));
  if (rest === null) {
    return { ok: false, message: "The URL contains an invalid branch or path segment." };
  }

  if (host === "raw.githubusercontent.com") {
    const [ref, ...pathParts] = rest;
    if (!ref || pathParts.length === 0) {
      return {
        ok: false,
        message: "Use a raw URL like raw.githubusercontent.com/<owner>/<repo>/<branch>/<file>.",
      };
    }
    return {
      ok: true,
      location: {
        kind: "file",
        file: {
          owner,
          repo,
          ref,
          path: pathParts.join("/"),
          filename: pathParts[pathParts.length - 1],
          rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${encodedPath(rest)}`,
          ambiguousSegments: rest,
        },
      },
    };
  }

  const [kind, ...tail] = rest;

  // Repository root: github.com/owner/repo
  if (!kind) {
    return { ok: true, location: { kind: "directory", directory: { owner, repo, ref: "", path: "" } } };
  }

  if (kind === "tree") {
    const [ref = "", ...pathParts] = tail;
    return {
      ok: true,
      location: {
        kind: "directory",
        directory: { owner, repo, ref, path: pathParts.join("/") },
      },
    };
  }

  if (kind === "blob" || kind === "raw") {
    const [ref, ...pathParts] = tail;
    if (!ref || pathParts.length === 0) {
      return {
        ok: false,
        message: `Use a file URL like github.com/<owner>/<repo>/${kind}/<branch>/<file>.`,
      };
    }
    return {
      ok: true,
      location: {
        kind: "file",
        file: {
          owner,
          repo,
          ref,
          path: pathParts.join("/"),
          filename: pathParts[pathParts.length - 1],
          rawUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${encodedPath([ref, ...pathParts])}`,
          ambiguousSegments: tail,
        },
      },
    };
  }

  return {
    ok: false,
    message: "Unsupported GitHub URL. Paste a repository, /tree/ folder, /blob/ file, or raw URL.",
  };
}

/** Backwards-compatible file-only parser. */
export function parseGitHubFileUrl(input: string): GitHubFileParseResult {
  const parsed = parseGitHubUrl(input);
  if (!parsed.ok) return parsed;
  if (parsed.location.kind !== "file") {
    return {
      ok: false,
      message: "That URL points to a repository or folder. The full summoner will pick its best source file.",
    };
  }
  return { ok: true, file: parsed.location.file };
}
