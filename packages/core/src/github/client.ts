import {
  GitHubAuthError,
  GitHubConflictError,
  GitHubError,
  GitHubNotFoundError,
} from "./errors.js";
import { decodeBase64Utf8, encodeBase64Utf8 } from "./base64.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export interface GitHubClientOptions {
  owner: string;
  repo: string;
  token: string;
  branch?: string;
  fetch?: typeof fetch;
  baseUrl?: string;
}

interface ContentsReadBody {
  content: string;
  sha: string;
  encoding: string;
}

export interface ReadResult<T> {
  data: T;
  sha: string;
  etag: string;
}

/** GitHub's `message` from an error response body, if any (never throws). */
async function errorDetail(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as { message?: unknown };
    return typeof body.message === "string" && body.message !== "" ? body.message : undefined;
  } catch {
    return undefined;
  }
}

export class GitHubClient {
  private readonly owner: string;
  private readonly repo: string;
  private readonly token: string;
  private readonly branch: string;
  private readonly fetchImpl: typeof fetch;
  private readonly baseUrl: string;

  constructor(opts: GitHubClientOptions) {
    this.owner = opts.owner;
    this.repo = opts.repo;
    this.token = opts.token;
    this.branch = opts.branch ?? "main";
    this.fetchImpl =
      opts.fetch ??
      ((input, init) => {
        if (typeof globalThis.fetch !== "function") {
          throw new Error(
            "fetch is not available in this environment; pass opts.fetch",
          );
        }
        return globalThis.fetch(input, init);
      });
    this.baseUrl = opts.baseUrl ?? "https://api.github.com";
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      Accept: "application/vnd.github+json",
      ...extra,
      Authorization: `Bearer ${this.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  private contentsUrl(path: string): string {
    const enc = path.split("/").map(encodeURIComponent).join("/");
    const o = encodeURIComponent(this.owner);
    const r = encodeURIComponent(this.repo);
    return `${this.baseUrl}/repos/${o}/${r}/contents/${enc}?ref=${encodeURIComponent(this.branch)}`;
  }

  private throwForStatus(res: Response, path: string): void {
    if (res.status === 401) throw new GitHubAuthError();
    if (res.status === 404) throw new GitHubNotFoundError(path);
    if (!res.ok) {
      throw new GitHubError(`GitHub ${res.status} on ${path}`, res.status);
    }
  }

  /**
   * Always a network read. GitHub marks contents responses
   * `Cache-Control: private, max-age=60`, so with the default cache mode a
   * browser may answer from its HTTP cache with a file up to a minute old.
   * `update()` relies on this read being current: it can decide "nothing to
   * change" without ever writing (so no 409 would catch a stale copy), and
   * after a 409 it must see the new sha or every retry fails the same way.
   */
  async read<T>(path: string): Promise<ReadResult<T>> {
    const res = await this.fetchImpl(this.contentsUrl(path), {
      method: "GET",
      headers: this.headers(),
      cache: "no-store",
    });
    this.throwForStatus(res, path);
    return this.parseRead<T>(res, path);
  }

  async readIfChanged<T>(
    path: string,
    etag: string,
  ): Promise<ReadResult<T> | null> {
    const res = await this.fetchImpl(this.contentsUrl(path), {
      method: "GET",
      headers: this.headers({ "If-None-Match": etag }),
      // Browsers already bypass their cache for a request that carries its
      // own If-None-Match; stated here so the 304 always comes from GitHub.
      cache: "no-store",
    });
    if (res.status === 304) return null;
    this.throwForStatus(res, path);
    return this.parseRead<T>(res, path);
  }

  private async parseRead<T>(res: Response, path: string): Promise<ReadResult<T>> {
    const body = (await res.json()) as ContentsReadBody;
    let decoded: string;
    if (typeof body.content === "string" && body.encoding === "base64") {
      decoded = decodeBase64Utf8(body.content);
    } else if (body.encoding === "none" && typeof body.sha === "string") {
      // Files over 1 MB: the JSON response carries only metadata. Fetch the
      // bytes from the Git blob for that exact sha (up to 100 MB), so the
      // content always matches the sha we later write against. A distinct URL
      // also means the browser HTTP cache can't hand back the metadata
      // response (same contents URL, different Accept) in its place.
      decoded = await this.readBlob(body.sha, path);
    } else {
      throw new GitHubError(
        `unexpected GitHub contents payload (encoding=${body.encoding})`,
        res.status,
      );
    }
    const data = JSON.parse(decoded) as T;
    return {
      data,
      sha: body.sha,
      etag: res.headers.get("etag") ?? "",
    };
  }

  private async readBlob(sha: string, path: string): Promise<string> {
    const o = encodeURIComponent(this.owner);
    const r = encodeURIComponent(this.repo);
    const res = await this.fetchImpl(
      `${this.baseUrl}/repos/${o}/${r}/git/blobs/${encodeURIComponent(sha)}`,
      {
        method: "GET",
        headers: this.headers({ Accept: "application/vnd.github.raw+json" }),
        cache: "no-store",
      },
    );
    this.throwForStatus(res, path);
    return res.text();
  }

  async write<T>(
    path: string,
    data: T,
    message: string,
    opts: { prevSha?: string } = {},
  ): Promise<{ sha: string; etag: string }> {
    const content = encodeBase64Utf8(JSON.stringify(data, null, 2));
    const body: Record<string, unknown> = {
      message,
      content,
      branch: this.branch,
    };
    if (opts.prevSha) body.sha = opts.prevSha;

    const res = await this.fetchImpl(this.contentsUrl(path), {
      method: "PUT",
      headers: this.headers({ "Content-Type": "application/json" }),
      body: JSON.stringify(body),
    });

    if (res.status === 409 || res.status === 422) {
      throw new GitHubConflictError(path, res.status, await errorDetail(res));
    }
    if (res.status === 401) throw new GitHubAuthError();
    if (!res.ok) {
      const detail = await errorDetail(res);
      throw new GitHubError(
        `GitHub ${res.status} on PUT ${path}${detail ? `: ${detail}` : ""}`,
        res.status,
      );
    }

    const respBody = (await res.json()) as { content: { sha: string } };
    return {
      sha: respBody.content.sha,
      etag: res.headers.get("etag") ?? "",
    };
  }

  /**
   * Read → mutate → write with optimistic concurrency.
   *
   * The `mutate` function MUST be pure: it receives the latest server-side
   * data and returns the next value. On a 409 (someone else wrote first),
   * the client re-reads and calls `mutate` again against the fresh data —
   * which is only safe if `mutate` does not close over stale state.
   *
   * `message` may be a function of the value about to be written (and the
   * value it replaces), for commit messages that describe what the mutation
   * actually did (e.g. how many entries it added). It is called after
   * `mutate` on every attempt, so a replay gets a message that matches the
   * replayed result.
   *
   * If `mutate` returns the very value it was given (`===`), there is nothing
   * to change: no write is made, so the history gets no empty commit, and the
   * result is the file as just read.
   */
  async update<T>(
    path: string,
    mutate: (current: T) => T,
    message: string | ((next: T, current: T) => string),
    opts: { maxAttempts?: number; baseDelayMs?: number } = {},
  ): Promise<ReadResult<T>> {
    const maxAttempts = opts.maxAttempts ?? 3;
    const baseDelayMs = opts.baseDelayMs ?? 200;
    let lastConflict: GitHubConflictError | null = null;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const current = await this.read<T>(path);
      const next = mutate(current.data);
      if (next === current.data) return current;
      const commitMessage =
        typeof message === "function" ? message(next, current.data) : message;
      try {
        const written = await this.write<T>(path, next, commitMessage, {
          prevSha: current.sha,
        });
        return { data: next, sha: written.sha, etag: written.etag };
      } catch (err) {
        if (!(err instanceof GitHubConflictError)) throw err;
        lastConflict = err;
        if (attempt < maxAttempts - 1) {
          await sleep(baseDelayMs * 2 ** attempt);
        }
      }
    }
    throw lastConflict ?? new GitHubConflictError(path);
  }
}
