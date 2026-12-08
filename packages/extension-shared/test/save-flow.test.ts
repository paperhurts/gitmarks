import { describe, it, expect, vi } from "vitest";
import {
  GitHubClient,
  GitHubNotFoundError,
  GitHubAuthError,
  bookmarksFileSchema,
  type BookmarksFile,
} from "@gitmarks/core";
import { saveBookmark } from "../src/lib/save-flow.js";
import { writeSource } from "../src/lib/write-source.js";

const source = writeSource("chrome", "ABCDE12F");
const nowIso = "2026-05-23T14:32:11Z";
const page = { url: "https://example.com/", title: "Example" };

function fakeClient(overrides: Partial<GitHubClient>): GitHubClient {
  return overrides as unknown as GitHubClient;
}

describe("saveBookmark", () => {
  it("calls update once and returns the new bookmark on the happy path", async () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const update = vi.fn(async (_path: any, mutate: (f: BookmarksFile) => BookmarksFile) => {
      const next = mutate({
        version: 1,
        updated_at: "2026-05-01T00:00:00Z",
        bookmarks: [],
      });
      return { data: next, sha: "newsha", etag: '"e"' };
    }) as any;
    const client = fakeClient({ update });

    const result = await saveBookmark(client, page, source, nowIso);

    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("unreachable");
    expect(result.bookmark.url).toBe("https://example.com/");
    expect(result.bookmark.added_from).toBe("chrome@ABCDE12F");
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0]![0]).toBe("bookmarks.json");
  });

  it("bootstraps an empty bookmarks.json on first save (404 path)", async () => {
    let updateCallCount = 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const update = vi.fn(async (_path: any, mutate: (f: BookmarksFile) => BookmarksFile) => {
      updateCallCount += 1;
      if (updateCallCount === 1) {
        throw new GitHubNotFoundError("bookmarks.json");
      }
      const next = mutate({
        version: 1,
        updated_at: "2026-05-01T00:00:00Z",
        bookmarks: [],
      });
      return { data: next, sha: "s2", etag: '"e2"' };
    }) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const write = vi.fn(async () => ({ sha: "s1", etag: '"e1"' })) as any;
    const client = fakeClient({ update, write });

    const result = await saveBookmark(client, page, source, nowIso);

    expect(result.ok).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const [path, data]: [string, any] = write.mock.calls[0]!;
    expect(path).toBe("bookmarks.json");
    expect(() => bookmarksFileSchema.parse(data)).not.toThrow();
    expect((data as BookmarksFile).bookmarks).toEqual([]);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("returns {ok:false, kind:'auth'} on a GitHubAuthError", async () => {
    const update = vi.fn(async () => {
      throw new GitHubAuthError();
    });
    const client = fakeClient({ update });

    const result = await saveBookmark(client, page, source, nowIso);

    expect(result).toEqual({
      ok: false,
      kind: "auth",
      message: expect.any(String),
    });
  });

  it("returns {ok:false, kind:'unknown'} on a non-GitHub error", async () => {
    const update = vi.fn(async () => {
      throw new Error("boom");
    });
    const client = fakeClient({ update });

    const result = await saveBookmark(client, page, source, nowIso);

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("unreachable");
    expect(result.kind).toBe("unknown");
  });

  // fetch() rejects with a differently-worded TypeError per engine when the
  // request never reaches GitHub; all three must map to the friendly message.
  it.each([
    ["Chrome", "Failed to fetch"],
    ["Firefox", "NetworkError when attempting to fetch resource."],
    ["Safari", "Load failed"],
  ])("maps %s's fetch failure (%s) to the network-error message", async (_browser, raw) => {
    const update = vi.fn(async () => {
      throw new TypeError(raw);
    });
    const client = fakeClient({ update });

    const result = await saveBookmark(client, page, source, nowIso);

    expect(result).toEqual({
      ok: false,
      kind: "unknown",
      message: "Network error — check your connection and try again.",
    });
  });
});

describe("saveBookmark — tags and URL dedupe", () => {
  const existing = {
    id: "01J0000000000000000000000A",
    url: "https://example.com/",
    title: "Old title",
    folder: "Research",
    tags: ["Rust", "dev"],
    added_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    added_from: "chrome@OTHER",
    deleted_at: null,
    notes: "n",
  };

  function capturingClient(initial: BookmarksFile) {
    let committed: BookmarksFile | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const update = vi.fn(async (_p: any, mutate: (f: BookmarksFile) => BookmarksFile) => {
      committed = mutate(initial);
      return { data: committed, sha: "s", etag: "" };
    }) as any;
    return { client: fakeClient({ update }), committed: () => committed!, update };
  }

  it("cleans and attaches tags on a new bookmark", async () => {
    const { client, committed } = capturingClient({ version: 1, updated_at: "x", bookmarks: [] });
    const result = await saveBookmark(client, page, source, nowIso, {
      tags: ["  dev ", "Dev", "", "a,b"],
    });
    expect(result.ok && result.outcome).toBe("added");
    expect(committed().bookmarks[0]!.tags).toEqual(["dev", "a b"]);
    expect(() => bookmarksFileSchema.parse(committed())).not.toThrow();
  });

  it("updates an existing active bookmark instead of duplicating, unioning tags by default", async () => {
    const { client, committed } = capturingClient({ version: 1, updated_at: "x", bookmarks: [existing] });
    const result = await saveBookmark(client, page, source, nowIso, { tags: ["rust", "docs"] });
    if (!result.ok) throw new Error("expected ok");
    expect(result.outcome).toBe("updated");
    expect(committed().bookmarks).toHaveLength(1);
    const bm = committed().bookmarks[0]!;
    expect(bm.tags).toEqual(["Rust", "dev", "docs"]);
    // Only tags change — title/folder/notes stay as the user left them.
    expect(bm.title).toBe("Old title");
    expect(bm.folder).toBe("Research");
    expect(bm.notes).toBe("n");
    expect(bm.updated_at).toBe(nowIso);
    expect(result.bookmark.id).toBe(existing.id);
  });

  it("replaceTags sets the exact tag list (allows removal)", async () => {
    const { client, committed } = capturingClient({ version: 1, updated_at: "x", bookmarks: [existing] });
    await saveBookmark(client, page, source, nowIso, { tags: ["dev"], replaceTags: true });
    expect(committed().bookmarks[0]!.tags).toEqual(["dev"]);
  });

  it("does not treat a tombstoned bookmark as existing", async () => {
    // Deleted "now": an old date would be GC'd (30-day tombstone TTL) before
    // the length assertion and stop exercising the tombstone check.
    const dead = { ...existing, deleted_at: nowIso };
    const { client, committed } = capturingClient({ version: 1, updated_at: "x", bookmarks: [dead] });
    const result = await saveBookmark(client, page, source, nowIso, { tags: ["x"] });
    expect(result.ok && result.outcome).toBe("added");
    expect(committed().bookmarks).toHaveLength(2);
  });

  it("decides add-vs-update from the replayed state on a 409 retry", async () => {
    // First attempt sees no bookmark; the retry sees one added concurrently.
    let finalState: BookmarksFile | null = null;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const update = vi.fn(async (_p: any, mutate: (f: BookmarksFile) => BookmarksFile) => {
      mutate({ version: 1, updated_at: "x", bookmarks: [] });
      finalState = mutate({ version: 1, updated_at: "x", bookmarks: [existing] });
      return { data: finalState, sha: "s", etag: "" };
    }) as any;
    const result = await saveBookmark(fakeClient({ update }), page, source, nowIso, { tags: ["new"] });
    if (!result.ok) throw new Error("expected ok");
    expect(result.outcome).toBe("updated");
    expect(finalState!.bookmarks).toHaveLength(1);
    expect(result.bookmark.tags).toEqual(["Rust", "dev", "new"]);
  });
});

describe("saveBookmark — attribution", () => {
  const empty: BookmarksFile = { version: 1, updated_at: "x", bookmarks: [] };

  type CommitMessage = string | ((next: BookmarksFile) => string);

  /** Resolve a commit message the way GitHubClient.update does: after the mutator ran. */
  function resolveMessage(message: CommitMessage, next: BookmarksFile): string {
    return typeof message === "function" ? message(next) : message;
  }

  function capturingClient(initial: BookmarksFile) {
    let committed: BookmarksFile | null = null;
    let message: string | null = null;
    const update = vi.fn(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (_p: any, mutate: (f: BookmarksFile) => BookmarksFile, msg: CommitMessage) => {
        committed = mutate(initial);
        message = resolveMessage(msg, committed);
        return { data: committed, sha: "s", etag: "" };
      },
    ) as any;
    return {
      client: fakeClient({ update }),
      committed: () => committed!,
      message: () => message!,
    };
  }

  it.each(["chrome", "firefox", "safari"] as const)(
    "records a save made in %s as %s@<machineId> in added_from and the commit message",
    async (browserLabel) => {
      const { client, committed, message } = capturingClient(empty);

      await saveBookmark(client, page, writeSource(browserLabel, "ABCDE12F"), nowIso);

      expect(committed().bookmarks[0]!.added_from).toBe(`${browserLabel}@ABCDE12F`);
      expect(message()).toBe(`add bookmark from ${browserLabel}@ABCDE12F`);
      expect(() => bookmarksFileSchema.parse(committed())).not.toThrow();
    },
  );

  const savedFromChrome = {
    id: "01J0000000000000000000000A",
    url: "https://example.com/",
    title: "Example",
    folder: "",
    tags: ["dev"],
    added_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    added_from: "chrome@OTHER",
    deleted_at: null,
    notes: null,
  };

  it("names the updating browser in a tag-update commit without rewriting added_from", async () => {
    const { client, committed, message } = capturingClient({ ...empty, bookmarks: [savedFromChrome] });

    await saveBookmark(client, page, writeSource("safari", "ABCDE12F"), nowIso, {
      tags: ["dev", "docs"],
      replaceTags: true,
    });

    expect(message()).toBe("update bookmark tags from safari@ABCDE12F");
    // added_from says where the bookmark was first saved; a later edit from
    // another browser must not relabel it.
    expect(committed().bookmarks[0]!.added_from).toBe("chrome@OTHER");
  });

  it("says 'update bookmark tags' when the URL turns out to be saved already", async () => {
    // The popup saved before it had loaded bookmarks.json, so it didn't ask to
    // replace tags — but the mutator finds the entry and only merges tags.
    const { client, committed, message } = capturingClient({ ...empty, bookmarks: [savedFromChrome] });

    const result = await saveBookmark(client, page, source, nowIso, { tags: ["docs"] });

    expect(result.ok && result.outcome).toBe("updated");
    expect(committed().bookmarks).toHaveLength(1);
    expect(message()).toBe("update bookmark tags from chrome@ABCDE12F");
  });

  it("says 'add bookmark' when the entry the popup meant to update is gone", async () => {
    // The popup prefilled tags from an entry that another device has since
    // deleted, so this save creates the bookmark again.
    const { client, committed, message } = capturingClient(empty);

    const result = await saveBookmark(client, page, source, nowIso, {
      tags: ["dev"],
      replaceTags: true,
    });

    expect(result.ok && result.outcome).toBe("added");
    expect(committed().bookmarks).toHaveLength(1);
    expect(message()).toBe("add bookmark from chrome@ABCDE12F");
  });

  describe("when the page is already saved with exactly these tags", () => {
    const before: BookmarksFile = { ...empty, bookmarks: [savedFromChrome] };

    /** Runs the mutator over `before` and keeps what it returned. */
    function passThroughClient() {
      let after: BookmarksFile | null = null;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const update = vi.fn(async (_p: any, mutate: (f: BookmarksFile) => BookmarksFile) => {
        after = mutate(before);
        return { data: after, sha: "s", etag: "" };
      }) as any;
      return { client: fakeClient({ update }), after: () => after };
    }

    it("hands the file back untouched and reports 'unchanged' (save made before the popup knew)", async () => {
      const { client, after } = passThroughClient();

      // No replaceTags: the popup hadn't loaded bookmarks.json yet. "dev" is
      // already on the entry, so the union adds nothing.
      const result = await saveBookmark(client, page, source, nowIso, { tags: ["dev"] });

      // The very same object: GitHubClient.update() skips the write for that.
      expect(after()).toBe(before);
      expect(result).toEqual({ ok: true, outcome: "unchanged", bookmark: savedFromChrome });
    });

    it("does the same with no tags at all", async () => {
      const { client, after } = passThroughClient();

      const result = await saveBookmark(client, page, source, nowIso);

      expect(after()).toBe(before);
      expect(result.ok && result.outcome).toBe("unchanged");
    });

    it("does the same when replaceTags asks for the tags it already has", async () => {
      const { client, after } = passThroughClient();

      const result = await saveBookmark(client, page, source, nowIso, {
        tags: ["dev"],
        replaceTags: true,
      });

      expect(after()).toBe(before);
      expect(result.ok && result.outcome).toBe("unchanged");
    });

    it("still writes when replaceTags removes a tag", async () => {
      const { client, after } = passThroughClient();

      const result = await saveBookmark(client, page, source, nowIso, { tags: [], replaceTags: true });

      expect(after()).not.toBe(before);
      expect(after()!.bookmarks[0]!.tags).toEqual([]);
      expect(result.ok && result.outcome).toBe("updated");
    });

    it("makes no commit on GitHub", async () => {
      const fetchMock = vi.fn(async () =>
        new Response(
          JSON.stringify({ content: btoa(JSON.stringify(before)), sha: "sha1", encoding: "base64" }),
          { status: 200, headers: { "content-type": "application/json", etag: '"sha1"' } },
        ),
      );
      const client = new GitHubClient({
        owner: "alice", repo: "marks", token: "t",
        fetch: fetchMock as unknown as typeof fetch,
      });

      const result = await saveBookmark(client, page, source, nowIso, { tags: ["dev"] });

      // One request: the read. No PUT follows it.
      expect(fetchMock.mock.calls.map((call) => (call as unknown as [string, RequestInit])[1].method))
        .toEqual(["GET"]);
      expect(result.ok && result.outcome).toBe("unchanged");
    });
  });

  it("follows the replayed outcome when a 409 retry sees a different file", async () => {
    const messages: string[] = [];
    const update = vi.fn(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      async (_p: any, mutate: (f: BookmarksFile) => BookmarksFile, msg: CommitMessage) => {
        // Attempt 1 loses the race; by attempt 2 another device has saved the page.
        const first = mutate(empty);
        messages.push(resolveMessage(msg, first));
        const second = mutate({ ...empty, bookmarks: [savedFromChrome] });
        messages.push(resolveMessage(msg, second));
        return { data: second, sha: "s", etag: "" };
      },
    ) as any;

    const result = await saveBookmark(fakeClient({ update }), page, source, nowIso, { tags: ["docs"] });

    expect(messages).toEqual([
      "add bookmark from chrome@ABCDE12F",
      "update bookmark tags from chrome@ABCDE12F",
    ]);
    // What the popup reports and the commit that landed agree.
    expect(result.ok && result.outcome).toBe("updated");
  });

  it("names the browser in the bootstrap commit on a first save", async () => {
    let calls = 0;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const update = vi.fn(async (_p: any, mutate: (f: BookmarksFile) => BookmarksFile) => {
      calls += 1;
      if (calls === 1) throw new GitHubNotFoundError("bookmarks.json");
      return { data: mutate(empty), sha: "s2", etag: "" };
    }) as any;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const write = vi.fn(async (_p: any, _d: any, _message: string) => ({ sha: "s1", etag: "" })) as any;

    await saveBookmark(fakeClient({ update, write }), page, writeSource("firefox", "ABCDE12F"), nowIso);

    expect(write.mock.calls[0]![2]).toBe("initialize bookmarks.json from firefox@ABCDE12F");
  });
});
