import { describe, it, expect } from "vitest";
import type { Bookmark, BookmarksFile } from "@gitmarks/core";
import {
  bulkAddTag,
  bulkRemoveTag,
  bulkSetFolder,
  bulkSoftDelete,
  bulkRestore,
  emptyTrash,
  emptyTrashMessage,
  moveToTrashMessage,
} from "../src/lib/bulk-mutations.js";

function mk(over: Partial<Bookmark> = {}): Bookmark {
  return {
    id: "01HXYZ8K7M9P3RQ2V5W6Z8B0C1",
    url: "https://example.com/",
    title: "Example",
    folder: "",
    tags: [],
    added_at: "2026-05-01T00:00:00Z",
    updated_at: "2026-05-01T00:00:00Z",
    added_from: "chrome@minerva",
    deleted_at: null,
    notes: null,
    ...over,
  };
}

const file: BookmarksFile = {
  version: 1,
  updated_at: "2026-05-23T00:00:00Z",
  bookmarks: [
    mk({ id: "01HXYZ8K7M9P3RQ2V5W6Z8B0CA", tags: ["daily"] }),
    mk({ id: "01HXYZ8K7M9P3RQ2V5W6Z8B0CB", tags: ["daily", "to-read"] }),
    mk({ id: "01HXYZ8K7M9P3RQ2V5W6Z8B0CC", tags: [] }),
    mk({ id: "01HXYZ8K7M9P3RQ2V5W6Z8B0CD", deleted_at: "2026-05-20T00:00:00Z" }),
  ],
};

const now = "2026-05-25T00:00:00Z";

describe("bulkAddTag", () => {
  it("adds a tag to each selected bookmark without duplicating", () => {
    const mutator = bulkAddTag(
      ["01HXYZ8K7M9P3RQ2V5W6Z8B0CA", "01HXYZ8K7M9P3RQ2V5W6Z8B0CB", "01HXYZ8K7M9P3RQ2V5W6Z8B0CC"],
      "daily",
      now,
    );
    const next = mutator(file);
    expect(next.bookmarks[0]!.tags).toEqual(["daily"]);
    expect(next.bookmarks[1]!.tags).toEqual(["daily", "to-read"]);
    expect(next.bookmarks[2]!.tags).toEqual(["daily"]);
  });

  it("returned mutator is pure (same input → same output)", () => {
    const mutator = bulkAddTag(["01HXYZ8K7M9P3RQ2V5W6Z8B0CA"], "new", now);
    expect(mutator(file)).toEqual(mutator(file));
  });
});

describe("bulkRemoveTag", () => {
  it("removes the tag from each selected bookmark; no-op when absent", () => {
    const mutator = bulkRemoveTag(
      ["01HXYZ8K7M9P3RQ2V5W6Z8B0CA", "01HXYZ8K7M9P3RQ2V5W6Z8B0CB", "01HXYZ8K7M9P3RQ2V5W6Z8B0CC"],
      "daily",
      now,
    );
    const next = mutator(file);
    expect(next.bookmarks[0]!.tags).toEqual([]);
    expect(next.bookmarks[1]!.tags).toEqual(["to-read"]);
    expect(next.bookmarks[2]!.tags).toEqual([]);
  });
});

describe("bulkSetFolder", () => {
  it("sets folder on each selected bookmark", () => {
    const mutator = bulkSetFolder(
      ["01HXYZ8K7M9P3RQ2V5W6Z8B0CA", "01HXYZ8K7M9P3RQ2V5W6Z8B0CB"],
      "Archive",
      now,
    );
    const next = mutator(file);
    expect(next.bookmarks[0]!.folder).toBe("Archive");
    expect(next.bookmarks[1]!.folder).toBe("Archive");
    expect(next.bookmarks[2]!.folder).toBe("");
  });
});

describe("bulkSoftDelete", () => {
  it("sets deleted_at on each selected bookmark", () => {
    const mutator = bulkSoftDelete(
      ["01HXYZ8K7M9P3RQ2V5W6Z8B0CA", "01HXYZ8K7M9P3RQ2V5W6Z8B0CB"],
      now,
    );
    const next = mutator(file);
    expect(next.bookmarks[0]!.deleted_at).toBe(now);
    expect(next.bookmarks[1]!.deleted_at).toBe(now);
    expect(next.bookmarks[2]!.deleted_at).toBeNull();
  });
});

describe("bulkRestore", () => {
  it("clears deleted_at on each selected bookmark", () => {
    const mutator = bulkRestore(["01HXYZ8K7M9P3RQ2V5W6Z8B0CD"], now);
    const next = mutator(file);
    expect(next.bookmarks[3]!.deleted_at).toBeNull();
    expect(next.bookmarks[3]!.updated_at).toBe(now);
  });

  it("skips an id that is no longer in the file", () => {
    // e.g. the trash was emptied on another device after this page loaded.
    const mutator = bulkRestore(["01HXYZ8K7M9P3RQ2V5W6Z8B0CZ"], now);
    expect(mutator(file)).toBe(file);
  });
});

describe("emptyTrash", () => {
  it("drops every soft-deleted entry, including ones deleted moments ago", () => {
    const now = "2026-11-08T12:00:00Z";
    const f: BookmarksFile = {
      version: 1,
      updated_at: now,
      bookmarks: [
        mk({ id: "01HXYZ8K7M9P3RQ2V5W6Z8B0D1" }),
        mk({ id: "01HXYZ8K7M9P3RQ2V5W6Z8B0D2", deleted_at: now }),
        mk({ id: "01HXYZ8K7M9P3RQ2V5W6Z8B0D3", deleted_at: "2026-01-01T00:00:00Z" }),
      ],
    };
    const next = emptyTrash(now)(f);
    expect(next.bookmarks.map((b) => b.id)).toEqual(["01HXYZ8K7M9P3RQ2V5W6Z8B0D1"]);
  });
});

describe("commit messages derived from the write", () => {
  const now = "2026-11-08T12:00:00Z";
  const A = "01HXYZ8K7M9P3RQ2V5W6Z8B0E1";
  const B = "01HXYZ8K7M9P3RQ2V5W6Z8B0E2";
  const C = "01HXYZ8K7M9P3RQ2V5W6Z8B0E3";
  const f = (bookmarks: Bookmark[]): BookmarksFile => ({ version: 1, updated_at: now, bookmarks });

  it("move to trash counts the entries this write tombstoned", () => {
    const current = f([mk({ id: A }), mk({ id: B }), mk({ id: C })]);
    const next = bulkSoftDelete([A, B], now)(current);
    expect(moveToTrashMessage(next, current)).toBe("bulk: move 2 to trash");
  });

  it("move to trash does not count an entry another device had already deleted", () => {
    // The page selected A and B, but B was tombstoned remotely before the write.
    const current = f([mk({ id: A }), mk({ id: B, deleted_at: "2026-11-07T00:00:00Z" })]);
    const next = bulkSoftDelete([A, B], now)(current);
    expect(moveToTrashMessage(next, current)).toBe("bulk: move 1 to trash");
  });

  it("empty trash counts the entries this write removed, not what the page last saw", () => {
    const current = f([mk({ id: A }), mk({ id: B, deleted_at: now }), mk({ id: C, deleted_at: now })]);
    const next = emptyTrash(now)(current);
    expect(emptyTrashMessage(next, current)).toBe("empty trash (2 entries)");
  });

  it("empty trash removes a tombstone dated after this device's clock", () => {
    // Written by a device whose clock runs ahead; age-based GC would keep it.
    const current = f([mk({ id: A }), mk({ id: B, deleted_at: "2026-11-08T12:05:00Z" })]);
    const next = emptyTrash(now)(current);
    expect(next.bookmarks.map((b) => b.id)).toEqual([A]);
    expect(emptyTrashMessage(next, current)).toBe("empty trash (1 entries)");
  });

  it("empty trash hands the file back untouched when there is nothing in the trash", () => {
    const current = f([mk({ id: A })]);
    // The very same object: GitHubClient.update() skips the write for that.
    expect(emptyTrash(now)(current)).toBe(current);
  });
});

describe("bulk actions that change nothing", () => {
  const A = "01HXYZ8K7M9P3RQ2V5W6Z8B0CA"; // tags: ["daily"]
  const B = "01HXYZ8K7M9P3RQ2V5W6Z8B0CB"; // tags: ["daily", "to-read"]
  const C = "01HXYZ8K7M9P3RQ2V5W6Z8B0CC"; // tags: []
  const D = "01HXYZ8K7M9P3RQ2V5W6Z8B0CD"; // already in the trash

  // The very same object back makes GitHubClient.update() skip the write.
  it.each([
    ["adding a tag every selected entry already has", bulkAddTag([A, B], "daily", now)],
    ["removing a tag no selected entry has", bulkRemoveTag([A, C], "to-read", now)],
    ["setting the folder the entries are already in", bulkSetFolder([A, B], "", now)],
    ["trashing an entry that is already in the trash", bulkSoftDelete([D], now)],
    ["restoring an entry that is not in the trash", bulkRestore([A], now)],
  ])("%s hands the file back untouched", (_what, mutator) => {
    expect(mutator(file)).toBe(file);
  });

  it("leaves updated_at alone on selected entries that did not change", () => {
    const next = bulkAddTag([A, C], "daily", now)(file);
    expect(next.bookmarks[0]!.updated_at).toBe("2026-05-01T00:00:00Z"); // A already had it
    expect(next.bookmarks[2]!.updated_at).toBe(now); // C gained it
  });

  it("does not re-stamp an entry that was already in the trash", () => {
    const next = bulkSoftDelete([A, D], now)(file);
    expect(next.bookmarks[0]!.deleted_at).toBe(now);
    expect(next.bookmarks[3]!.deleted_at).toBe("2026-05-20T00:00:00Z");
  });

  it("an id that is gone from the file does not fail the action for the rest", () => {
    const GONE = "01HXYZ8K7M9P3RQ2V5W6Z8B0CZ";
    const next = bulkAddTag([GONE, C], "daily", now)(file);
    expect(next.bookmarks[2]!.tags).toEqual(["daily"]);
    expect(next.bookmarks).toHaveLength(file.bookmarks.length);
  });
});
