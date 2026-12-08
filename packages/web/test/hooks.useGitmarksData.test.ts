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

    const mutator = (f: TagsFile) => f;
    await act(async () => {
      await result.current.writeTags(mutator, "test commit");
    });

    expect(update).toHaveBeenCalledWith("tags.json", mutator, "test commit");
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

    const mutator = (f: BookmarksFile) => f;
    await act(async () => {
      await result.current.writeBookmarks(mutator, "bulk: move to trash");
    });

    expect(update).toHaveBeenCalledWith("bookmarks.json", mutator, "bulk: move to trash");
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

    expect(update).toHaveBeenCalledWith("bookmarks.json", mutator, message);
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
