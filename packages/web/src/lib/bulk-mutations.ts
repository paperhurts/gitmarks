import type { Bookmark, BookmarksFile } from "@gitmarks/core";
import { updateBookmarks } from "@gitmarks/core";

type Mutator = (file: BookmarksFile) => BookmarksFile;

/**
 * A commit message derived from what a write actually did. GitHubClient.update
 * calls it after the mutator, on every attempt, with the file about to be
 * written and the one it replaces — so the numbers are right even when the
 * page's copy of the file was stale or a 409 replay changed the outcome.
 */
export type CommitMessage = (next: BookmarksFile, current: BookmarksFile) => string;

/** Entries that are not in the trash. */
export function activeCount(file: BookmarksFile): number {
  return file.bookmarks.filter((b) => b.deleted_at == null).length;
}

/** For `bulkSoftDelete`: how many entries this write moved to the trash. */
export const moveToTrashMessage: CommitMessage = (next, current) =>
  `bulk: move ${activeCount(current) - activeCount(next)} to trash`;

/** For `emptyTrash`: how many entries this write removed from the file. */
export const emptyTrashMessage: CommitMessage = (next, current) =>
  `empty trash (${current.bookmarks.length - next.bookmarks.length} entries)`;

type Patch = Partial<Omit<Bookmark, "id">>;

/**
 * Patch each selected entry, skipping the ones `patchFor` says would not
 * change (it returns null), so untouched entries keep their `updated_at`.
 * Returns the file itself when nothing changes at all, which makes
 * GitHubClient.update skip the write instead of committing a no-op.
 * A selected id that is no longer in the file (another device deleted it and
 * the trash was emptied since this page loaded) is skipped too: there is
 * nothing to do for it, and it must not fail the action for the rest.
 */
function patchSelected(
  file: BookmarksFile,
  ids: string[],
  patchFor: (existing: Bookmark) => Patch | null,
  nowIso: string,
): BookmarksFile {
  const byId = new Map(file.bookmarks.map((b) => [b.id, b]));
  const patches: Array<{ id: string; patch: Patch }> = [];
  for (const id of ids) {
    const existing = byId.get(id);
    if (existing == null) continue;
    const patch = patchFor(existing);
    if (patch != null) patches.push({ id, patch });
  }
  if (patches.length === 0) return file;
  return updateBookmarks(file, patches, nowIso);
}

export function bulkAddTag(ids: string[], tag: string, nowIso: string): Mutator {
  return (file) =>
    patchSelected(file, ids, (b) => (b.tags.includes(tag) ? null : { tags: [...b.tags, tag] }), nowIso);
}

export function bulkRemoveTag(ids: string[], tag: string, nowIso: string): Mutator {
  return (file) =>
    patchSelected(
      file,
      ids,
      (b) => (b.tags.includes(tag) ? { tags: b.tags.filter((t) => t !== tag) } : null),
      nowIso,
    );
}

export function bulkSetFolder(ids: string[], folder: string, nowIso: string): Mutator {
  return (file) => patchSelected(file, ids, (b) => (b.folder === folder ? null : { folder }), nowIso);
}

export function bulkSoftDelete(ids: string[], nowIso: string): Mutator {
  // An entry already in the trash keeps its original deleted_at.
  return (file) =>
    patchSelected(file, ids, (b) => (b.deleted_at != null ? null : { deleted_at: nowIso }), nowIso);
}

export function bulkRestore(ids: string[], nowIso: string): Mutator {
  return (file) =>
    patchSelected(file, ids, (b) => (b.deleted_at == null ? null : { deleted_at: null }), nowIso);
}

/**
 * Permanently drop every soft-deleted entry from bookmarks.json now (git
 * history keeps them). A device that hasn't polled since the deletes keeps
 * its local copies, since it never sees their tombstones.
 *
 * Every tombstone goes, whatever its timestamp: comparing deleted_at with this
 * device's clock (as age-based GC does) would keep one written by a device
 * whose clock runs ahead.
 *
 * Returns the file itself when the trash is already empty (another device got
 * there first), which makes GitHubClient.update skip the write.
 */
export function emptyTrash(nowIso: string): Mutator {
  return (file) => {
    const kept = file.bookmarks.filter((b) => b.deleted_at == null);
    if (kept.length === file.bookmarks.length) return file;
    return { ...file, updated_at: nowIso, bookmarks: kept };
  };
}
