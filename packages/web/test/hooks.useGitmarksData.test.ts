import { describe, it, expect, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { BookmarksFile, TagsFile } from "@gitmarks/core";
import { GitHubNotFoundError } from "@gitmarks/core";
import { useGitmarksData } from "../src/hooks/useGitmarksData.js";
import { bulkAddTag, bulkSoftDelete, emptyTrash } from "../src/lib/bulk-mutations.js";
import { dedupeBookmarks } from "../src/lib/dedupe.js";
import { addTag, renameTag, setTagColor } from "../src/lib/tag-mutations.js";
import type { GitHubClient } from "@gitmarks/core";

const bookmarksFile: BookmarksFile = {
  version: 1,
  updated_at: "2026-05-23T00:00:00Z",
  bookmarks: [],
};
const tagsFile: TagsFile = { version: 1, tags: {} };

function fakeClient(over: Partial<GitHubClient> = {}): GitHubClient {
  const base: any = {
    read: vi.fn().mockImplementation(async (path: string) => {
      if (path === "bookmarks.json") return { data: bookmarksFile, sha: "b1", etag: '"b"' };
      if (path === "tags.json") return { data: tagsFile, sha: "t1", etag: '"t"' };
      throw new Error("unexpected path");
    }),
    readIfChanged: vi.fn().mockResolvedValue(null),
    update: vi.fn(),
  };
  return Object.assign(base, over) as GitHubClient;
}

describe("useGitmarksData", () => {
  it("loads both files on mount", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.bookmarksFile).toEqual(bookmarksFile);
    expect(result.current.tagsFile).toEqual(tagsFile);
    expect(result.current.error).toBeNull();
  });

  it("refresh() uses readIfChanged with the stored etag and skips on 304", async () => {
    const client = fakeClient();
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.refresh();
    });

    expect((client.readIfChanged as any)).toHaveBeenCalledWith("bookmarks.json", '"b"');
    expect((client.readIfChanged as any)).toHaveBeenCalledWith("tags.json", '"t"');
  });

  it("refresh() applies a fresh result when ETag changes", async () => {
    const updated: BookmarksFile = { ...bookmarksFile, updated_at: "2026-05-24T00:00:00Z" };
    const client = fakeClient({
      readIfChanged: vi.fn().mockImplementation(async (path: string) => {
        if (path === "bookmarks.json") return { data: updated, sha: "b2", etag: '"b2"' };
        return null;
      }),
    } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.bookmarksFile).toEqual(updated);
  });

  it("writeTags() calls client.update on tags.json with the mutator", async () => {
    const update = vi.fn().mockResolvedValue({ data: tagsFile, sha: "t2", etag: '"t2"' });
    const client = fakeClient({ update } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const added: TagsFile = { version: 1, tags: { dev: { color: "#00ffff", description: null } } };
    const mutator = vi.fn((_f: TagsFile) => added);
    await act(async () => {
      await result.current.writeTags(mutator, "test commit");
    });

    expect(update).toHaveBeenCalledWith("tags.json", expect.any(Function), "test commit");
    // What update() is given runs the caller's mutator on the remote file.
    const passed = update.mock.calls[0]![1] as (f: TagsFile) => TagsFile;
    expect(passed(tagsFile)).toBe(added);
    expect(mutator).toHaveBeenCalledWith(tagsFile);
  });

  it("writeBookmarks() calls client.update on bookmarks.json with the mutator", async () => {
    const updatedFile: BookmarksFile = {
      version: 1,
      updated_at: "2026-05-25T00:00:00Z",
      bookmarks: [],
    };
    const update = vi.fn().mockResolvedValue({ data: updatedFile, sha: "b2", etag: '"b2"' });
    const client = fakeClient({ update } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const mutator = vi.fn((_f: BookmarksFile) => updatedFile);
    await act(async () => {
      await result.current.writeBookmarks(mutator, "bulk: move to trash");
    });

    expect(update).toHaveBeenCalledWith("bookmarks.json", expect.any(Function), "bulk: move to trash");
    const passed = update.mock.calls[0]![1] as (f: BookmarksFile) => BookmarksFile;
    expect(passed(bookmarksFile)).toBe(updatedFile);
    expect(result.current.bookmarksFile).toEqual(updatedFile);
  });

  it("writeBookmarks() hands a message function to client.update untouched", async () => {
    const update = vi.fn().mockResolvedValue({
      data: { version: 1, updated_at: "2026-05-25T00:00:00Z", bookmarks: [] },
      sha: "b2",
      etag: '"b2"',
    });
    const client = fakeClient({ update } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    const mutator = (f: BookmarksFile) => f;
    const message = (next: BookmarksFile, current: BookmarksFile) =>
      `changed ${next.bookmarks.length - current.bookmarks.length}`;
    await act(async () => {
      await result.current.writeBookmarks(mutator, message);
    });

    expect(update).toHaveBeenCalledWith("bookmarks.json", expect.any(Function), message);
  });

  it("a mutator that changes nothing still hands update() the very object it was given", async () => {
    // update() skips the write only for the same object back; validating the
    // remote file makes a copy, so the hook must map "unchanged" back to it.
    const update = vi.fn().mockResolvedValue({ data: bookmarksFile, sha: "b1", etag: '"b"' });
    const client = fakeClient({ update } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.writeBookmarks((f) => f, "noop");
    });

    const passed = update.mock.calls[0]![1] as (f: BookmarksFile) => BookmarksFile;
    const remote: BookmarksFile = { version: 1, updated_at: "2026-05-23T00:00:00Z", bookmarks: [] };
    expect(passed(remote)).toBe(remote);
  });

  it("refuses to build a write on a remote file that fails its schema", async () => {
    const malformed = { version: 1, updated_at: "not a date", bookmarks: [] } as unknown as BookmarksFile;
    // Like GitHubClient.update: run the mutator on what was read.
    const update = vi.fn(async (_p: string, mutate: (f: BookmarksFile) => BookmarksFile) => ({
      data: mutate(malformed),
      sha: "b2",
      etag: '"b2"',
    }));
    const mutator = vi.fn((f: BookmarksFile) => ({ ...f }));
    const client = fakeClient({ update } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let failure: unknown;
    await act(async () => {
      await result.current.writeBookmarks(mutator, "x").catch((err) => { failure = err; });
    });

    expect(String(failure)).toMatch(/bookmarks\.json failed schema validation/);
    expect(mutator).not.toHaveBeenCalled();
    expect(result.current.bookmarksFile).toEqual(bookmarksFile); // state untouched
  });

  it("does not put an unvalidated write result into state", async () => {
    const malformed = { version: 2, updated_at: "2026-05-23T00:00:00Z", bookmarks: [] };
    const update = vi.fn().mockResolvedValue({ data: malformed, sha: "b2", etag: '"b2"' });
    const client = fakeClient({ update } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let failure: unknown;
    await act(async () => {
      await result.current.writeBookmarks((f) => f, "x").catch((err) => { failure = err; });
    });

    expect(String(failure)).toMatch(/failed schema validation/);
    expect(result.current.bookmarksFile).toEqual(bookmarksFile);
  });

  it("refresh() surfaces a malformed remote file as an error instead of rendering it", async () => {
    const client = fakeClient({
      readIfChanged: vi.fn().mockImplementation(async (path: string) =>
        path === "bookmarks.json"
          ? { data: { version: 1, updated_at: "nope", bookmarks: [] }, sha: "b2", etag: '"b2"' }
          : null),
    } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.error).toMatch(/bookmarks\.json failed schema validation/);
    expect(result.current.bookmarksFile).toEqual(bookmarksFile);
  });

  it("writeTags() creates tags.json when the repo doesn't have one yet", async () => {
    const added: TagsFile = { version: 1, tags: { dev: { color: "#00ffff", description: null } } };
    const update = vi
      .fn()
      .mockRejectedValueOnce(new GitHubNotFoundError("tags.json"))
      .mockResolvedValueOnce({ data: added, sha: "t2", etag: '"t2"' });
    const write = vi.fn().mockResolvedValue({ sha: "t1", etag: '"t1"' });
    const client = fakeClient({
      // The repo has bookmarks.json but no tags.json: the page renders from an empty one.
      read: vi.fn().mockImplementation(async (path: string) => {
        if (path === "bookmarks.json") return { data: bookmarksFile, sha: "b1", etag: '"b"' };
        throw new GitHubNotFoundError(path);
      }),
      update,
      write,
    } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.tagsFile).toEqual({ version: 1, tags: {} });

    await act(async () => {
      await result.current.writeTags(() => added, "web: update tags");
    });

    expect(write).toHaveBeenCalledWith("tags.json", { version: 1, tags: {} }, "web: initialize tags.json");
    expect(update).toHaveBeenCalledTimes(2);
    expect(result.current.tagsFile).toEqual(added);
  });

  it("writeTags() does not swallow other failures as 'file missing'", async () => {
    const update = vi.fn().mockRejectedValue(new Error("GitHub 500 on tags.json"));
    const write = vi.fn();
    const client = fakeClient({ update, write } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));

    let failure: unknown;
    await act(async () => {
      await result.current.writeTags((f) => f, "x").catch((err) => { failure = err; });
    });

    expect(String(failure)).toMatch(/GitHub 500/);
    expect(write).not.toHaveBeenCalled();
  });

  it("sets error when initial read throws", async () => {
    const client = fakeClient({
      read: vi.fn().mockRejectedValue(new Error("boom")),
    } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toMatch(/boom/);
    expect(result.current.bookmarksFile).toBeNull();
  });

  it("seeds an empty BookmarksFile when bookmarks.json 404s on first load", async () => {
    const client = fakeClient({
      read: vi.fn().mockImplementation(async (path: string) => {
        if (path === "bookmarks.json") throw new GitHubNotFoundError(path);
        if (path === "tags.json") return { data: tagsFile, sha: "t1", etag: '"t"' };
        throw new Error("unexpected path");
      }),
    } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeNull();
    expect(result.current.bookmarksFile).toEqual({ version: 1, updated_at: "", bookmarks: [] });
    expect(result.current.tagsFile).toEqual(tagsFile);
  });

  it("sets error when bookmarks.json fails schema validation", async () => {
    const client = fakeClient({
      read: vi.fn().mockImplementation(async (path: string) => {
        if (path === "bookmarks.json") return { data: { version: "wrong" }, sha: "b1", etag: '"b"' };
        if (path === "tags.json") return { data: tagsFile, sha: "t1", etag: '"t"' };
        throw new Error("unexpected path");
      }),
    } as any);
    const { result } = renderHook(() => useGitmarksData(client));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toMatch(/schema validation/i);
    expect(result.current.bookmarksFile).toBeNull();
  });

  // What a write sends to GitHub is whatever the mutator returns. The schemas
  // only describe the fields this build knows, and parsing drops the rest, so
  // a write built on the parsed copy would erase fields added by a newer
  // client or by hand — for every device.
  describe("fields the schema doesn't know survive a write", () => {
    const NOW = "2026-11-08T12:00:00Z";
    const A = "01HXYZ8K7M9P3RQ2V5W6Z8B0F1";
    const B = "01HXYZ8K7M9P3RQ2V5W6Z8B0F2";
    const C = "01HXYZ8K7M9P3RQ2V5W6Z8B0F3";
    const entry = (id: string, over: Record<string, unknown> = {}) => ({
      id,
      url: "https://example.com/a",
      title: "A",
      folder: "",
      tags: [] as string[],
      added_at: "2026-05-01T00:00:00Z",
      updated_at: "2026-05-01T00:00:00Z",
      added_from: "chrome@AAAAAAAA",
      deleted_at: null as string | null,
      notes: null,
      ...over,
    });

    /** Runs the hook's write against `remote`, the way GitHubClient.update would, and returns what it would PUT. */
    async function written<T>(
      path: "bookmarks.json" | "tags.json",
      remote: T,
      write: (hook: ReturnType<typeof useGitmarksData>) => Promise<void>,
    ): Promise<T> {
      let put: T | null = null;
      const update = vi.fn(async (p: string, mutate: (f: T) => T) => {
        expect(p).toBe(path);
        put = mutate(remote);
        return { data: put, sha: "s2", etag: '"s2"' };
      });
      const client = fakeClient({ update } as any);
      const { result } = renderHook(() => useGitmarksData(client));
      await waitFor(() => expect(result.current.loading).toBe(false));
      await act(async () => {
        await write(result.current);
      });
      return put!;
    }

    // An extra key at the top level, on an entry the write touches, on one it
    // leaves alone, and on a second entry for the same URL (for dedupe).
    const remoteBookmarks = {
      version: 1,
      updated_at: "2026-05-01T00:00:00Z",
      future_setting: { sort: "manual" },
      bookmarks: [
        entry(A, { pinned: true }),
        entry(B, { url: "https://example.com/b", reading_time: 7 }),
        entry(C, { pinned: false }),
      ],
    } as unknown as BookmarksFile;

    it.each([
      ["a bulk tag", bulkAddTag([A], "new", NOW)],
      ["a bulk move to trash", bulkSoftDelete([A], NOW)],
      ["dedupe", dedupeBookmarks(NOW)],
    ])("bookmarks.json: %s keeps them, at the top level and on every entry", async (_what, mutator) => {
      const put = (await written("bookmarks.json", remoteBookmarks, (hook) =>
        hook.writeBookmarks(mutator, "x"),
      )) as unknown as { future_setting: unknown; bookmarks: Array<Record<string, unknown>> };

      expect(put).not.toBe(remoteBookmarks); // it really was a write
      expect(put.future_setting).toEqual({ sort: "manual" });
      const byId = new Map(put.bookmarks.map((b) => [b.id, b]));
      expect(byId.get(A)!.pinned).toBe(true);
      expect(byId.get(B)!.reading_time).toBe(7);
      expect(byId.get(C)!.pinned).toBe(false);
    });

    it("bookmarks.json: empty trash keeps them on the entries that remain", async () => {
      const remote = {
        ...remoteBookmarks,
        bookmarks: [entry(A, { pinned: true }), entry(B, { url: "https://example.com/b", deleted_at: NOW })],
      } as unknown as BookmarksFile;

      const put = (await written("bookmarks.json", remote, (hook) =>
        hook.writeBookmarks(emptyTrash(NOW), "x"),
      )) as unknown as { future_setting: unknown; bookmarks: Array<Record<string, unknown>> };

      expect(put.future_setting).toEqual({ sort: "manual" });
      expect(put.bookmarks).toHaveLength(1);
      expect(put.bookmarks[0]!.pinned).toBe(true);
    });

    const remoteTags = {
      version: 1,
      future_setting: "keep me",
      tags: {
        dev: { color: "#00ffff", description: null, icon: "wrench" },
        read: { color: "#ff00ff", description: "later", icon: "book" },
      },
    } as unknown as TagsFile;

    it.each([
      ["a colour change", (f: TagsFile) => setTagColor(f, "dev", "#112233")],
      ["a new tag", (f: TagsFile) => addTag(f, "new", "#445566", null)],
      ["a rename", (f: TagsFile) => renameTag(f, "dev", "development")],
    ])("tags.json: %s keeps them, at the top level and on every tag", async (_what, mutator) => {
      const put = (await written("tags.json", remoteTags, (hook) =>
        hook.writeTags(mutator, "x"),
      )) as unknown as { future_setting: unknown; tags: Record<string, Record<string, unknown>> };

      expect(put.future_setting).toBe("keep me");
      expect((put.tags.dev ?? put.tags.development)!.icon).toBe("wrench");
      expect(put.tags.read!.icon).toBe("book");
    });

    it("still renders only what the schema knows", async () => {
      // The page's own copy is the parsed one: unknown fields are carried
      // through writes, not into the UI.
      const client = fakeClient({
        update: vi.fn(async (_p: string, mutate: (f: BookmarksFile) => BookmarksFile) => ({
          data: mutate(remoteBookmarks),
          sha: "s2",
          etag: '"s2"',
        })),
      } as any);
      const { result } = renderHook(() => useGitmarksData(client));
      await waitFor(() => expect(result.current.loading).toBe(false));

      await act(async () => {
        await result.current.writeBookmarks(bulkAddTag([A], "new", NOW), "x");
      });

      const shown = result.current.bookmarksFile as unknown as Record<string, unknown>;
      expect(shown.future_setting).toBeUndefined();
      expect((result.current.bookmarksFile!.bookmarks[0] as Record<string, unknown>).pinned).toBeUndefined();
      expect(result.current.bookmarksFile!.bookmarks[0]!.tags).toEqual(["new"]);
    });
  });
});
