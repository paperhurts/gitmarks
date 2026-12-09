import type {
  Bookmark,
  GitHubClient,
} from "@gitmarks/core";
import {
  GitHubAuthError,
  GitHubConflictError,
  GitHubError,
  GitHubNotFoundError,
  addBookmark,
  addBookmarks,
  isSafeBookmarkUrl,
  mergeTags,
  updateBookmark,
} from "@gitmarks/core";
import { buildBookmark } from "./bookmark-factory.js";
import { updateBookmarksOrBootstrap } from "./bookmarks-file.js";
import { isNetworkFailureMessage, NETWORK_ERROR_MESSAGE } from "./network-error.js";
import type { WriteSource } from "./write-source.js";

export interface PageInfo {
  url: string;
  title: string;
}

export type SaveFailure = {
  ok: false;
  kind: "not_configured" | "auth" | "conflict" | "not_found" | "unknown";
  message: string;
};

/**
 * `added`: a new bookmark was appended. `updated`: an active bookmark with the
 * same (normalized) URL already existed, so its tags were updated instead of
 * creating a duplicate; `bookmark` is the post-update entry. `unchanged`: it
 * already existed with exactly these tags, so nothing was written; `bookmark`
 * is the entry as it stands.
 */
export type SaveOutcome = "added" | "updated" | "unchanged";

export type SaveResult =
  | { ok: true; bookmark: Bookmark; outcome: SaveOutcome }
  | SaveFailure;

/** Outcome of a "save all tabs" batch. `total` is the number of pages handed in. */
export type SaveAllTabsResult =
  | {
      ok: true;
      /** Bookmarks actually appended (after unsafe-URL and duplicate skips). */
      saved: number;
      /** Pages dropped because their URL scheme isn't a safe bookmark scheme. */
      skippedUnsafe: number;
      /** Safe pages dropped because the URL already existed (or repeated in the batch). */
      skippedDuplicate: number;
      total: number;
    }
  | SaveFailure;

export interface SaveOptions {
  stripTrackingParams?: boolean;
  /** Tags for the bookmark (cleaned via normalizeTag). */
  tags?: readonly string[];
}

export interface SaveBookmarkOptions extends SaveOptions {
  /**
   * When the URL is already bookmarked: true replaces its tags with `tags`
   * (the popup prefilled the existing tags, so `tags` is the full desired set
   * and may remove some); false/omitted unions them, so a save made before the
   * popup knew about the existing entry can never drop tags.
   */
  replaceTags?: boolean;
}

export async function saveBookmark(
  client: GitHubClient,
  page: PageInfo,
  source: WriteSource,
  nowIso: string,
  opts: SaveBookmarkOptions = {},
): Promise<SaveResult> {
  const bookmark = buildBookmark({
    url: page.url,
    title: page.title,
    source,
    nowIso,
    tags: opts.tags ?? [],
    ...(opts.stripTrackingParams !== undefined
      ? { stripTrackingParams: opts.stripTrackingParams }
      : {}),
  });
  // Set by the final (possibly replayed) mutator run, so they describe the
  // state that actually committed.
  let saved: Bookmark = bookmark;
  let outcome: SaveOutcome = "added";
  // A function, not a string: add-vs-update is decided inside the mutator,
  // against the file as it is on GitHub, and can differ from what the popup
  // expected (or flip on a 409 replay). update() asks for the message after
  // each mutator run, so the commit says what that run did.
  const commitMsg = (): string =>
    outcome === "updated"
      ? `update bookmark tags from ${source}`
      : `add bookmark from ${source}`;
  try {
    await updateBookmarksOrBootstrap(
      client,
      (current) => {
        // Dedupe by URL against the *current* remote state inside the mutator
        // (not popup state), so a 409 replay sees concurrent edits.
        const existing = current.bookmarks.find(
          (b) => b.deleted_at == null && b.url === bookmark.url,
        );
        if (existing == null) {
          saved = bookmark;
          outcome = "added";
          return addBookmark(current, bookmark, nowIso);
        }
        const tags = opts.replaceTags
          ? bookmark.tags
          : mergeTags(existing.tags, bookmark.tags);
        if (tags.length === existing.tags.length && tags.every((t, i) => t === existing.tags[i])) {
          // Already saved with exactly these tags: hand the file back untouched
          // so nothing is written, rather than committing an "update" whose
          // only change is a timestamp.
          saved = existing;
          outcome = "unchanged";
          return current;
        }
        saved = { ...existing, tags, updated_at: nowIso };
        outcome = "updated";
        return updateBookmark(current, existing.id, { tags }, nowIso);
      },
      commitMsg,
      source,
      nowIso,
    );
    return { ok: true, bookmark: saved, outcome };
  } catch (err) {
    console.error("[gitmarks] saveBookmark failed", err);
    return classify(err);
  }
}

/**
 * Save every page in `pages` (the current window's tabs) in one batched
 * `bookmarks.json` write. Unsafe-scheme pages are skipped up front; the rest
 * are de-duped by URL against existing active bookmarks (and within the batch)
 * inside the mutator, so the count stays correct across a 409 replay. All
 * saved bookmarks land in `opts.folder` (default root).
 */
export async function saveAllTabs(
  client: GitHubClient,
  pages: PageInfo[],
  source: WriteSource,
  nowIso: string,
  opts: SaveOptions & { folder?: string } = {},
): Promise<SaveAllTabsResult> {
  const total = pages.length;
  const safe = pages.filter((p) => isSafeBookmarkUrl(p.url));
  const skippedUnsafe = total - safe.length;

  const candidates = safe.map((p) =>
    buildBookmark({
      url: p.url,
      title: p.title,
      source,
      nowIso,
      folder: opts.folder ?? "",
      tags: opts.tags ?? [],
      ...(opts.stripTrackingParams !== undefined
        ? { stripTrackingParams: opts.stripTrackingParams }
        : {}),
    }),
  );

  if (candidates.length === 0) {
    return { ok: true, saved: 0, skippedUnsafe, skippedDuplicate: 0, total };
  }

  // Captured from the final (possibly replayed) mutator run — deterministic
  // given the file state that actually committed, so the count is authoritative.
  let saved = 0;
  // A function, not a string: the number actually added is only known once
  // the mutator has de-duped against the current file. update() asks for the
  // message after each mutator run, so the commit says what that run added.
  const commitMsg = (): string => `add ${saved} bookmark(s) from open tabs (${source})`;
  try {
    await updateBookmarksOrBootstrap(
      client,
      (current) => {
        const next = addBookmarks(current, candidates, nowIso);
        saved = next.bookmarks.length - current.bookmarks.length;
        // Every tab was already bookmarked: hand the file back untouched so
        // nothing is written, rather than committing "add 0 bookmark(s)".
        return saved === 0 ? current : next;
      },
      commitMsg,
      source,
      nowIso,
    );
    return {
      ok: true,
      saved,
      skippedUnsafe,
      skippedDuplicate: candidates.length - saved,
      total,
    };
  } catch (err) {
    console.error("[gitmarks] saveAllTabs failed", err);
    return classify(err);
  }
}

function classify(err: unknown): SaveFailure {
  if (err instanceof GitHubAuthError) {
    return { ok: false, kind: "auth", message: err.message };
  }
  if (err instanceof GitHubConflictError) {
    return { ok: false, kind: "conflict", message: err.message };
  }
  if (err instanceof GitHubNotFoundError) {
    return { ok: false, kind: "not_found", message: err.message };
  }
  if (err instanceof GitHubError) {
    return { ok: false, kind: "unknown", message: err.message };
  }
  const message = err instanceof Error ? err.message : String(err);
  if (isNetworkFailureMessage(message)) {
    return { ok: false, kind: "unknown", message: NETWORK_ERROR_MESSAGE };
  }
  return { ok: false, kind: "unknown", message };
}
