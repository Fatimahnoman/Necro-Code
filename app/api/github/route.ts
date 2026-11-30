import type { NextRequest } from "next/server";
import {
  parseGitHubUrl,
  type GitHubFileRef,
  type GitHubSummonFailure,
  type GitHubSummonSuccess,
} from "@/lib/github";
import { languageIdFromFilename } from "@/lib/languages";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Matches the SSE route's artifact cap so a summoned file is never truncated. */
const MAX_CODE_CHARS = 24_000;
/** UTF-8 worst case is 4 bytes per char; stop reading past this. */
const MAX_BYTES = MAX_CODE_CHARS * 4;
const FETCH_TIMEOUT_MS = 12_000;
const MAX_REDIRECTS = 2;
const RAW_HOST = "raw.githubusercontent.com";
const API_BASE = "https://api.github.com";
const MAX_DIRECTORIES = 40;
const MAX_DIR_ENTRIES = 300;

const PRIORITY_NAMES = [
  "index.ts", "index.js", "main.py", "app.py",
  "main.cpp", "main.cc", "main.cxx", "main.c",
  "main.java", "main.go", "main.rs", "main.ts", "main.js",
  "app.ts", "app.js", "program.cs", "main.rb", "main.php", "main.sh",
];

const SOURCE_EXTENSIONS = [
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".cpp", ".cc",
  ".cxx", ".c", ".h", ".hpp", ".java", ".go", ".rs", ".cs", ".rb",
  ".php", ".sh", ".sql", ".kt", ".swift", ".scala", ".hs", ".lua",
  ".pl", ".r",
];

interface GitHubEntry {
  type?: string;
  name?: string;
  path?: string;
  download_url?: string | null;
  size?: number;
}

interface GitHubRepoMeta {
  default_branch?: string;
}

class RouteError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

function fail(message: string, status: number): Response {
  return Response.json({ ok: false, message } satisfies GitHubSummonFailure, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

function apiHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "NecroCode",
  };
  const token = process.env.GITHUB_TOKEN?.trim() || process.env.GH_TOKEN?.trim();
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

async function fetchApiJson<T>(
  url: string,
  signal: AbortSignal,
  notFoundMessage: string,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: apiHeaders(),
      cache: "no-store",
      signal,
    });
  } catch {
    throw new RouteError("Could not reach the GitHub API.", 502);
  }

  if (response.status === 401) {
    throw new RouteError("GitHub rejected the configured token. Check GITHUB_TOKEN.", 401);
  }
  if (response.status === 403) {
    throw new RouteError(
      "GitHub API rate limit reached. Try again later or configure GITHUB_TOKEN.",
      429,
    );
  }
  if (response.status === 404) throw new RouteError(notFoundMessage, 404);
  if (!response.ok) {
    throw new RouteError(`GitHub API returned HTTP ${response.status}.`, 502);
  }

  try {
    return (await response.json()) as T;
  } catch {
    throw new RouteError("GitHub API returned invalid JSON.", 502);
  }
}

/** Fetch only from raw.githubusercontent.com, following at most two same-host redirects. */
async function fetchRaw(rawUrl: string, signal: AbortSignal): Promise<Response> {
  let target = rawUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const parsed = new URL(target);
    if (parsed.protocol !== "https:" || parsed.hostname !== RAW_HOST) {
      throw new RouteError("Only raw.githubusercontent.com files may be fetched.", 502);
    }
    const response = await fetch(target, {
      method: "GET",
      redirect: "manual",
      cache: "no-store",
      signal,
      headers: { Accept: "text/plain, */*;q=0.1", "User-Agent": "NecroCode" },
    });
    if (response.status < 300 || response.status >= 400) return response;

    const location = response.headers.get("location");
    if (!location) return response;
    const next = new URL(location, target);
    if (next.protocol !== "https:" || next.hostname !== RAW_HOST) {
      throw new RouteError("GitHub redirected outside raw.githubusercontent.com.", 502);
    }
    target = next.toString();
  }
  throw new RouteError("GitHub redirected too many times.", 502);
}

async function readCapped(response: Response): Promise<Uint8Array | null> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_BYTES) return null;
  if (!response.body) return new Uint8Array();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function isSourceEntry(entry: GitHubEntry): boolean {
  if (entry.type !== "file" || typeof entry.download_url !== "string") return false;
  const name = (entry.name ?? entry.path?.split("/").pop() ?? "").toLowerCase();
  if (!name) return false;
  if (/^(readme|license|licence|copying|notice|changelog|contributing|authors)(\.|$)/.test(name)) {
    return false;
  }
  if (/package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|\.sum$/.test(name)) return false;
  if (/^(tailwind|next|vite|webpack|babel|eslint|jest|vitest|postcss)\.config\./i.test(name)) return false;
  if (/^tsconfig(\..+)?\.json$/i.test(name)) return false;
  return SOURCE_EXTENSIONS.some((extension) => name.endsWith(extension));
}

function rankEntry(entry: GitHubEntry): number {
  const name = (entry.name ?? entry.path?.split("/").pop() ?? "").toLowerCase();
  const priority = PRIORITY_NAMES.indexOf(name);
  if (priority >= 0) return priority;
  const extension = SOURCE_EXTENSIONS.findIndex((item) => name.endsWith(item));
  return PRIORITY_NAMES.length + (extension < 0 ? SOURCE_EXTENSIONS.length : extension);
}

function bestEntry(entries: GitHubEntry[]): GitHubEntry | null {
  const candidates = entries.filter(isSourceEntry).slice(0, MAX_DIR_ENTRIES);
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) => rankEntry(a) - rankEntry(b) || (a.path ?? "").localeCompare(b.path ?? ""),
  );
  return candidates[0];
}

function joinPath(folder: string, name: string): string {
  return folder ? `${folder}/${name}` : name;
}

function toFileRef(
  owner: string,
  repo: string,
  ref: string,
  entry: GitHubEntry,
  folder: string,
): GitHubFileRef | null {
  const path = entry.path || joinPath(folder, entry.name ?? "");
  if (!path || !entry.download_url) return null;
  let raw: URL;
  try {
    raw = new URL(entry.download_url);
  } catch {
    return null;
  }
  if (raw.protocol !== "https:" || raw.hostname !== RAW_HOST) return null;
  return {
    owner,
    repo,
    ref,
    path,
    filename: path.split("/").pop() || path,
    rawUrl: raw.toString(),
  };
}

async function contentsUrl(
  owner: string,
  repo: string,
  ref: string,
  folder: string,
): Promise<string> {
  const path = folder
    ? "/" + folder.split("/").map((part) => encodeURIComponent(part)).join("/")
    : "";
  return `${API_BASE}/repos/${owner}/${repo}/contents${path}?ref=${encodeURIComponent(ref)}`;
}

async function resolveDefaultRef(
  owner: string,
  repo: string,
  signal: AbortSignal,
): Promise<string> {
  const meta = await fetchApiJson<GitHubRepoMeta>(
    `${API_BASE}/repos/${owner}/${repo}`,
    signal,
    "Repository not found, empty, or private. Check the URL; private repositories need GITHUB_TOKEN.",
  );
  return meta.default_branch || "main";
}

async function findBestFile(
  directory: { owner: string; repo: string; ref: string; path: string },
  signal: AbortSignal,
): Promise<GitHubFileRef> {
  const ref = directory.ref || (await resolveDefaultRef(directory.owner, directory.repo, signal));
  const queue: string[] = [directory.path];
  let visited = 0;

  while (queue.length > 0 && visited < MAX_DIRECTORIES) {
    const folder = queue.shift() ?? "";
    const payload = await fetchApiJson<GitHubEntry | GitHubEntry[]>(
      await contentsUrl(directory.owner, directory.repo, ref, folder),
      signal,
      "Repository or folder not found, empty, or private. Check the branch and path.",
    );

    if (!Array.isArray(payload)) {
      const file = toFileRef(directory.owner, directory.repo, ref, payload, folder);
      if (file) return file;
      break;
    }

    const entries = payload.slice(0, MAX_DIR_ENTRIES);
    const winner = bestEntry(entries);
    if (winner) {
      const file = toFileRef(directory.owner, directory.repo, ref, winner, folder);
      if (file) return file;
    }

    for (const entry of entries) {
      if (entry.type === "dir" && entry.name && queue.length < MAX_DIRECTORIES) {
        queue.push(joinPath(folder, entry.name));
      }
    }
    visited += 1;
  }

  throw new RouteError(
    "No supported source file found in that repository or folder. Try a direct file URL.",
    422,
  );
}

/**
 * GitHub blob URLs cannot tell where a branch name ends and the path begins
 * (branches may contain `/`). Try every split from shortest to longest and let
 * the Contents API identify the one that really points at a file.
 */
async function resolveExactFile(
  owner: string,
  repo: string,
  segments: string[],
  signal: AbortSignal,
): Promise<GitHubFileRef> {
  for (let split = 1; split < segments.length; split += 1) {
    const ref = segments.slice(0, split).join("/");
    const path = segments.slice(split).join("/");
    if (!path) continue;
    let payload: GitHubEntry | GitHubEntry[];
    try {
      payload = await fetchApiJson<GitHubEntry | GitHubEntry[]>(
        await contentsUrl(owner, repo, ref, path),
        signal,
        "not found",
      );
    } catch (cause) {
      if (cause instanceof RouteError && cause.status === 404) continue;
      throw cause;
    }
    if (!Array.isArray(payload) && payload.type === "file") {
      const file = toFileRef(owner, repo, ref, payload, path.split("/").slice(0, -1).join("/"));
      if (file) return file;
    }
  }
  throw new RouteError(
    "File not found. Check the branch/path; private repositories need GITHUB_TOKEN.",
    404,
  );
}

async function summonFile(
  file: GitHubFileRef,
  signal: AbortSignal,
): Promise<GitHubSummonSuccess> {
  const response = await fetchRaw(file.rawUrl, signal);

  if (response.status === 404) {
    throw new RouteError(
      "File not found. Check the branch and path; private repositories are not supported without GITHUB_TOKEN.",
      404,
    );
  }
  if (!response.ok) {
    throw new RouteError(`GitHub returned HTTP ${response.status}.`, 502);
  }

  const bytes = await readCapped(response);
  if (bytes === null) {
    throw new RouteError(
      `File is larger than the ${MAX_CODE_CHARS.toLocaleString("en-US")}-character ritual limit.`,
      413,
    );
  }
  if (bytes.includes(0)) throw new RouteError("That looks like a binary file, not source code.", 415);

  let code: string;
  try {
    code = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new RouteError("The file is not valid UTF-8 text.", 415);
  }
  code = code.replace(/^\uFEFF/, "");

  if (code.trim().length === 0) throw new RouteError("The file is empty.", 422);
  if (code.length > MAX_CODE_CHARS) {
    throw new RouteError(
      `File is larger than the ${MAX_CODE_CHARS.toLocaleString("en-US")}-character ritual limit.`,
      413,
    );
  }

  return {
    ok: true,
    code,
    owner: file.owner,
    repo: file.repo,
    ref: file.ref,
    path: file.path,
    filename: file.filename,
    language: languageIdFromFilename(file.filename),
    lines: code.split(/\r\n?|\n/).length,
  };
}

export async function POST(req: NextRequest): Promise<Response> {
  let input = "";
  try {
    const body = (await req.json()) as { url?: unknown };
    if (typeof body.url === "string") input = body.url;
  } catch {
    return fail("Send JSON like { \"url\": \"https://github.com/...\" }.", 400);
  }

  const parsed = parseGitHubUrl(input);
  if (!parsed.ok) return fail(parsed.message, 400);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  try {
    const file =
      parsed.location.kind === "file"
        ? parsed.location.file.ambiguousSegments
          ? await resolveExactFile(
              parsed.location.file.owner,
              parsed.location.file.repo,
              parsed.location.file.ambiguousSegments,
              controller.signal,
            )
          : parsed.location.file
        : await findBestFile(parsed.location.directory, controller.signal);
    return Response.json(await summonFile(file, controller.signal), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (cause) {
    if (controller.signal.aborted) {
      return fail(`GitHub did not answer within ${FETCH_TIMEOUT_MS / 1000} seconds.`, 504);
    }
    if (cause instanceof RouteError) return fail(cause.message, cause.status);
    return fail("Could not reach GitHub.", 502);
  } finally {
    clearTimeout(timer);
  }
}
