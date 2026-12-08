import { describe, it, expect, vi } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import type { BookmarksFile, TagsFile } from "@gitmarks/core";
import { GitHubNotFoundError } from "@gitmarks/core";
import { useGitmarksData } from "../src/hooks/useGitmarksData.js";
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
});
