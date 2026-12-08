import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { BookmarksFile, GitHubClient } from "@gitmarks/core";
import {
  registerListeners,
  flushPending,
  __resetForTest,
} from "../src/lib/listeners.js";
import { IdMap, asUlid, asNodeId } from "../src/lib/id-mapping.js";
import { suppress } from "../src/lib/suppression.js";
import { writeSource } from "../src/lib/write-source.js";

const BAR = "bar-id";
const OTHER = "other-id";
const source = writeSource("chrome", "ABCDE12F");

function fakeClient(over: any): GitHubClient {
  return over as GitHubClient;
}

describe("listeners", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    __resetForTest();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("registerListeners hooks all 4 events", () => {
    registerListeners({
      getClient: async () => fakeClient({}),
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });
    expect(browser.bookmarks.onCreated.addListener).toHaveBeenCalledTimes(1);
    expect(browser.bookmarks.onChanged.addListener).toHaveBeenCalledTimes(1);
    expect(browser.bookmarks.onMoved.addListener).toHaveBeenCalledTimes(1);
    expect(browser.bookmarks.onRemoved.addListener).toHaveBeenCalledTimes(1);
  });

  it("flush pushes a pending create through GitHubClient.update", async () => {
    const update = vi.fn(async (_p: string, mutate: any) => {
      const next = mutate({ version: 1, updated_at: "x", bookmarks: [] });
      return { data: next, sha: "s", etag: "" };
    });
    const client = fakeClient({ update });
    const idMap = await IdMap.load();

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    createListener("node-new", {
      id: "node-new",
      parentId: BAR,
      title: "New",
      url: "https://new.example/",
    });

    await flushPending();

    expect(update).toHaveBeenCalledTimes(1);
    const callArgs = update.mock.calls[0]!;
    const mutate = callArgs[1] as (f: any) => any;
    const result = mutate({ version: 1, updated_at: "x", bookmarks: [] });
    expect(result.bookmarks.length).toBe(1);
    expect(result.bookmarks[0]!.url).toBe("https://new.example/");
  });

  it("attributes synced creates and the commit to the browser the listener runs in", async () => {
    let written: BookmarksFile | null = null;
    let message: string | null = null;
    const update = vi.fn(async (_p: string, mutate: any, msg: (next: BookmarksFile) => string) => {
      written = mutate({ version: 1, updated_at: "x", bookmarks: [] });
      // Resolved the way GitHubClient.update does: after the mutator ran.
      message = msg(written!);
      return { data: written, sha: "s", etag: "" };
    });
    const idMap = await IdMap.load();

    registerListeners({
      getClient: async () => fakeClient({ update }),
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => writeSource("firefox", "ABCDE12F"),
    });

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    createListener("node-new", {
      id: "node-new",
      parentId: BAR,
      title: "New",
      url: "https://new.example/",
    });

    await flushPending();

    expect(written!.bookmarks[0]!.added_from).toBe("firefox@ABCDE12F");
    expect(message).toBe("sync 1 change(s) from firefox@ABCDE12F");
  });

  describe("commit message and no-op batches", () => {
    type CommitMessage = string | ((next: BookmarksFile) => string);

    const remote: BookmarksFile = {
      version: 1,
      updated_at: "x",
      bookmarks: [{
        id: "existing-ulid",
        url: "https://example.com/",
        title: "Same title",
        folder: "",
        tags: [],
        added_at: "2026-05-01T00:00:00Z",
        updated_at: "2026-05-01T00:00:00Z",
        added_from: "chrome@other",
        deleted_at: null,
        notes: null,
      }],
    };

    /** Register listeners over `remote`, with node-existing already mapped. */
    async function setup() {
      const seen: { next?: BookmarksFile; message?: string } = {};
      const update = vi.fn(
        async (_p: string, mutate: (f: BookmarksFile) => BookmarksFile, message: CommitMessage) => {
          seen.next = mutate(remote);
          // Resolved the way GitHubClient.update does: after the mutator ran.
          seen.message = typeof message === "function" ? message(seen.next) : message;
          return { data: seen.next, sha: "s", etag: "" };
        },
      );
      const idMap = await IdMap.load();
      idMap.set(asUlid("existing-ulid"), asNodeId("node-existing"));
      registerListeners({
        getClient: async () => fakeClient({ update }),
        getIdMap: async () => idMap,
        getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
        getSource: async () => source,
      });
      const mocks = browser.bookmarks as any;
      return {
        seen,
        created: mocks.onCreated.addListener.mock.calls[0]![0],
        changed: mocks.onChanged.addListener.mock.calls[0]![0],
      };
    }

    it("counts the entries that changed, not the events received", async () => {
      const { seen, created, changed } = await setup();

      // Three events, but the rename is to the title the entry already has.
      changed("node-existing", { title: "Same title" });
      created("node-new", { id: "node-new", parentId: BAR, title: "New", url: "https://new.example/" });
      changed("node-new", { title: "New, renamed" });

      await flushPending();

      // One entry was added (and renamed in the same batch); nothing else moved.
      expect(seen.message).toBe("sync 1 change(s) from chrome@ABCDE12F");
      expect(seen.next!.bookmarks.map((b) => b.title)).toEqual(["Same title", "New, renamed"]);
    });

    it("counts an edit and an add as two changes", async () => {
      const { seen, created, changed } = await setup();

      changed("node-existing", { title: "Different title" });
      created("node-new", { id: "node-new", parentId: BAR, title: "New", url: "https://new.example/" });

      await flushPending();

      expect(seen.message).toBe("sync 2 change(s) from chrome@ABCDE12F");
    });

    it("hands the file back untouched when no event changes anything", async () => {
      const { seen, changed } = await setup();

      changed("node-existing", { title: "Same title" });
      changed("node-existing", { url: "https://example.com/" });

      await flushPending();

      // The very same object: GitHubClient.update() skips the write for that.
      expect(seen.next).toBe(remote);
    });
  });

  describe("a native bookmark for a page that is already saved", () => {
    const saved = (over: Partial<BookmarksFile["bookmarks"][number]> = {}) => ({
      id: "saved-ulid",
      url: "https://example.com/article",
      title: "Saved from the popup",
      folder: "",
      tags: ["dev"],
      added_at: "2026-05-01T00:00:00Z",
      updated_at: "2026-05-01T00:00:00Z",
      added_from: "firefox@other",
      deleted_at: null,
      notes: null,
      ...over,
    });

    async function setup(bookmarks: BookmarksFile["bookmarks"], mapped: Array<[ulid: string, nodeId: string]> = []) {
      const remote: BookmarksFile = { version: 1, updated_at: "x", bookmarks };
      const seen: { next?: BookmarksFile; message?: string } = {};
      const update = vi.fn(
        async (_p: string, mutate: (f: BookmarksFile) => BookmarksFile, message: (next: BookmarksFile, current: BookmarksFile) => string) => {
          seen.next = mutate(remote);
          seen.message = message(seen.next, remote);
          return { data: seen.next, sha: "s", etag: "" };
        },
      );
      const idMap = await IdMap.load();
      for (const [ulid, nodeId] of mapped) idMap.set(asUlid(ulid), asNodeId(nodeId));
      registerListeners({
        getClient: async () => fakeClient({ update }),
        getIdMap: async () => idMap,
        getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
        getSource: async () => source,
      });
      const mocks = browser.bookmarks as any;
      const fireCreated = mocks.onCreated.addListener.mock.calls[0]![0];
      return {
        remote,
        seen,
        idMap,
        created: (nodeId: string, url: string, title = "Native") =>
          fireCreated(nodeId, { id: nodeId, parentId: BAR, title, url }),
        changed: mocks.onChanged.addListener.mock.calls[0]![0],
      };
    }

    it("adopts the existing entry instead of adding a second one for the URL", async () => {
      // Saved from the popup; the poll hasn't mirrored it into the tree yet.
      const { remote, seen, idMap, created } = await setup([saved()]);

      // Same page, as the browser spells it (trailing slash, fragment).
      created("node-native", "https://example.com/article/#top");
      await flushPending();

      expect(seen.next).toBe(remote); // nothing to write
      expect(idMap.ulidForNode(asNodeId("node-native"))).toBe("saved-ulid");
    });

    it("sends later edits in the same batch to the adopted entry", async () => {
      const { seen, created, changed } = await setup([saved()]);

      created("node-native", "https://example.com/article");
      changed("node-native", { title: "Renamed natively" });
      await flushPending();

      expect(seen.next!.bookmarks).toHaveLength(1);
      expect(seen.next!.bookmarks[0]).toMatchObject({ id: "saved-ulid", title: "Renamed natively", tags: ["dev"] });
      expect(seen.message).toBe("sync 1 change(s) from chrome@ABCDE12F");
    });

    it("does not take over an entry that already belongs to another local bookmark", async () => {
      const { remote, seen, idMap, created } = await setup([saved()], [["saved-ulid", "node-first"]]);

      created("node-second", "https://example.com/article");
      await flushPending();

      expect(seen.next).toBe(remote);
      expect(idMap.ulidForNode(asNodeId("node-first"))).toBe("saved-ulid");
      expect(idMap.ulidForNode(asNodeId("node-second"))).toBeUndefined();
    });

    it("uploads one entry when the same new page is bookmarked twice in one batch", async () => {
      const { seen, idMap, created } = await setup([]);

      created("node-1", "https://new.example/");
      created("node-2", "https://new.example/");
      await flushPending();

      expect(seen.next!.bookmarks.map((b) => b.url)).toEqual(["https://new.example/"]);
      expect(idMap.ulidForNode(asNodeId("node-1"))).toBe(seen.next!.bookmarks[0]!.id);
      expect(idMap.ulidForNode(asNodeId("node-2"))).toBeUndefined();
    });

    it("adds a new entry when the only match is in the trash", async () => {
      // Deleted just now: an old tombstone would be dropped by the 30-day GC
      // that rides along with the write, and hide what this checks.
      const { seen, idMap, created } = await setup([saved({ deleted_at: new Date().toISOString() })]);

      created("node-native", "https://example.com/article");
      await flushPending();

      expect(seen.next!.bookmarks).toHaveLength(2);
      const added = seen.next!.bookmarks[1]!;
      expect(added).toMatchObject({ url: "https://example.com/article", deleted_at: null });
      expect(idMap.ulidForNode(asNodeId("node-native"))).toBe(added.id);
    });

    it("makes the same choice when a 409 replay is what finds the saved entry", async () => {
      const first: BookmarksFile = { version: 1, updated_at: "x", bookmarks: [] };
      const second: BookmarksFile = { version: 1, updated_at: "x", bookmarks: [saved()] };
      let final: BookmarksFile | null = null;
      const update = vi.fn(async (_p: string, mutate: (f: BookmarksFile) => BookmarksFile) => {
        mutate(first);          // attempt 1: adds, then loses the race
        final = mutate(second); // attempt 2: the page has been saved meanwhile
        return { data: final, sha: "s", etag: "" };
      });
      const idMap = await IdMap.load();
      registerListeners({
        getClient: async () => fakeClient({ update }),
        getIdMap: async () => idMap,
        getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
        getSource: async () => source,
      });
      const fireCreated = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
      fireCreated("node-native", { id: "node-native", parentId: BAR, title: "Native", url: "https://example.com/article" });

      await flushPending();

      expect(final).toBe(second);
      expect(idMap.ulidForNode(asNodeId("node-native"))).toBe("saved-ulid");
    });
  });

  it("flush skips events for suppressed URLs", async () => {
    const update = vi.fn(async (_p: string, mutate: any) => ({ data: mutate({ version: 1, updated_at: "x", bookmarks: [] }), sha: "s", etag: "" }));
    const client = fakeClient({ update });
    const idMap = await IdMap.load();

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    suppress("https://suppressed.example/");

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    createListener("node-x", {
      id: "node-x",
      parentId: BAR,
      title: "Sup",
      url: "https://suppressed.example/",
    });

    await flushPending();

    expect(update).not.toHaveBeenCalled();
  });

  it("keeps an event that arrives while a fully suppressed batch is being flushed", async () => {
    let written: BookmarksFile | null = null;
    const update = vi.fn(async (_p: string, mutate: any) => {
      written = mutate({ version: 1, updated_at: "x", bookmarks: [] });
      return { data: written, sha: "s", etag: "" };
    });
    const idMap = await IdMap.load();
    // Runs once, in the middle of the first flush (while it awaits its deps).
    let duringFlush: (() => void) | null = null;

    registerListeners({
      getClient: async () => fakeClient({ update }),
      getIdMap: async () => {
        duringFlush?.();
        duringFlush = null;
        return idMap;
      },
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });
    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];

    // The echo of a remote change we just applied: suppressed.
    suppress("https://echo.example/");
    createListener("node-echo", { id: "node-echo", parentId: BAR, title: "Echo", url: "https://echo.example/" });
    // The user bookmarks a page while that batch is being flushed.
    duringFlush = () =>
      createListener("node-user", { id: "node-user", parentId: BAR, title: "Mine", url: "https://user.example/" });

    await flushPending();
    expect(update).not.toHaveBeenCalled(); // the snapshot held only the echo

    await flushPending();
    expect(update).toHaveBeenCalledTimes(1);
    expect(written!.bookmarks.map((b) => b.url)).toEqual(["https://user.example/"]);
  });

  it("debounces: multiple rapid events → single flush", async () => {
    const update = vi.fn(async (_p: string, mutate: any) => ({ data: mutate({ version: 1, updated_at: "x", bookmarks: [] }), sha: "s", etag: "" }));
    const client = fakeClient({ update });

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    for (let i = 0; i < 5; i++) {
      createListener(`node-${i}`, {
        id: `node-${i}`,
        parentId: BAR,
        title: `T${i}`,
        url: `https://example.com/${i}`,
      });
    }

    expect(update).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(600);

    expect(update).toHaveBeenCalledTimes(1);
  });

  // I4: applyBatch purity under simulated 409 retry
  it("applyBatch is idempotent when client.update calls mutate twice (409 retry)", async () => {
    // Simulate update() calling mutate twice (once on initial, once on retry after 409).
    // The mutate fn must produce identical results both times so the final write
    // doesn't double-add bookmarks.
    const capturedResults: BookmarksFile[] = [];
    const update = vi.fn(async (_p: string, mutate: any) => {
      const initial: BookmarksFile = { version: 1, updated_at: "x", bookmarks: [] };
      const first = mutate(initial);
      capturedResults.push(first);
      const second = mutate(initial); // simulate 409 retry against fresh data
      capturedResults.push(second);
      return { data: second, sha: "s", etag: "" };
    });
    const client = fakeClient({ update });
    const idMap = await IdMap.load();

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    createListener("node-new", {
      id: "node-new",
      parentId: BAR,
      title: "Doc",
      url: "https://example.com/doc",
    });

    await flushPending();

    expect(capturedResults.length).toBe(2);
    // Both invocations must produce structurally identical files.
    expect(capturedResults[0]!.bookmarks.length).toBe(1);
    expect(capturedResults[1]!.bookmarks.length).toBe(1);
    expect(capturedResults[0]!.bookmarks[0]!.id).toBe(capturedResults[1]!.bookmarks[0]!.id);
    expect(capturedResults[0]!.bookmarks[0]!.url).toBe(capturedResults[1]!.bookmarks[0]!.url);
  });

  // I5: onChanged dispatch
  it("onChanged dispatches a title-only update through GitHubClient.update", async () => {
    let captured: BookmarksFile | null = null;
    const update = vi.fn(async (_p: string, mutate: any) => {
      const initial: BookmarksFile = {
        version: 1,
        updated_at: "x",
        bookmarks: [
          {
            id: "existing-ulid",
            url: "https://example.com/",
            title: "Old",
            folder: "",
            tags: [],
            added_at: "y",
            updated_at: "y",
            added_from: "chrome@other",
            deleted_at: null,
            notes: null,
          },
        ],
      };
      captured = mutate(initial);
      return { data: captured, sha: "s", etag: "" };
    });
    const client = fakeClient({ update });
    const idMap = await IdMap.load();
    // Pre-link the existing bookmark to a chrome node.
    idMap.set(asUlid("existing-ulid"), asNodeId("node-existing"));

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const changeListener = (browser.bookmarks.onChanged.addListener as any).mock.calls[0]![0];
    changeListener("node-existing", { title: "New title" });

    await flushPending();

    expect(captured).not.toBeNull();
    expect(captured!.bookmarks[0]!.title).toBe("New title");
  });

  it("native title + url edit preserves gitmarks-only fields (tags, notes)", async () => {
    // Tags exist only in bookmarks.json — the native tree can't carry them.
    // A native edit must patch url/title only, never reset tags to [].
    let captured: BookmarksFile | null = null;
    const update = vi.fn(async (_p: string, mutate: any) => {
      const initial: BookmarksFile = {
        version: 1,
        updated_at: "x",
        bookmarks: [
          {
            id: "existing-ulid",
            url: "https://example.com/",
            title: "Old",
            folder: "",
            tags: ["dev", "Rust"],
            added_at: "y",
            updated_at: "y",
            added_from: "chrome@other",
            deleted_at: null,
            notes: "keep me",
          },
        ],
      };
      captured = mutate(initial);
      return { data: captured, sha: "s", etag: "" };
    });
    const idMap = await IdMap.load();
    idMap.set(asUlid("existing-ulid"), asNodeId("node-existing"));

    registerListeners({
      getClient: async () => fakeClient({ update }),
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const changeListener = (browser.bookmarks.onChanged.addListener as any).mock.calls[0]![0];
    changeListener("node-existing", { title: "New title", url: "https://example.com/moved" });

    await flushPending();

    const bm = captured!.bookmarks[0]!;
    expect(bm.title).toBe("New title");
    expect(bm.url).toBe("https://example.com/moved");
    expect(bm.tags).toEqual(["dev", "Rust"]);
    expect(bm.notes).toBe("keep me");
  });

  it("create + update on the same nodeId within one batch lands with the updated title (issue #19)", async () => {
    // User creates a bookmark and then immediately renames it within the
    // 500ms debounce window. Both events land in the same flush batch.
    // Pre-fix: the update event saw idMap.ulidForNode == null (the create's
    // mapping isn't applied until after the write succeeds) and the surviving
    // filter dropped the update entirely. Result: the file written to GitHub
    // had the ORIGINAL title.
    // Fix: surviving filter accepts updates whose nodeId has a create in the
    // same batch; applyBatch's update branch consults createUlids when idMap
    // returns null.
    let captured: BookmarksFile | null = null;
    const update = vi.fn(async (_p: string, mutate: any) => {
      captured = mutate({ version: 1, updated_at: "x", bookmarks: [] });
      return { data: captured, sha: "s", etag: "" };
    });
    const client = fakeClient({ update });

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    const changeListener = (browser.bookmarks.onChanged.addListener as any).mock.calls[0]![0];

    createListener("node-1", {
      id: "node-1",
      parentId: BAR,
      title: "Original",
      url: "https://example.com/",
    });
    changeListener("node-1", { title: "Renamed" });

    await flushPending();

    expect(captured).not.toBeNull();
    expect(captured!.bookmarks.length).toBe(1);
    expect(captured!.bookmarks[0]!.title).toBe("Renamed");
  });

  it("onChanged with no URL is suppressed when nodeId is in the node-suppression registry (title-only echo from apply-remote)", async () => {
    // Issue #18 finding A: apply-remote's browser.bookmarks.update({title})
    // fires onChanged with changeInfo.url === undefined. URL-suppression
    // doesn't catch the echo. NodeId-suppression does.
    const update = vi.fn();
    const client = fakeClient({ update });
    const idMap = await IdMap.load();
    idMap.set(asUlid("u1"), asNodeId("node-1"));

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const { suppressNode } = await import("../src/lib/suppression.js");
    suppressNode("node-1");

    const changeListener = (browser.bookmarks.onChanged.addListener as any).mock.calls[0]![0];
    changeListener("node-1", { title: "new" });

    await flushPending();

    expect(update).not.toHaveBeenCalled();
  });

  it("onRemoved for an unmapped node skips the GitHub round-trip entirely (issue #18 symmetric to #8)", async () => {
    const update = vi.fn();
    const client = fakeClient({ update });

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const removeListener = (browser.bookmarks.onRemoved.addListener as any).mock.calls[0]![0];
    removeListener("never-mapped-node", {
      parentId: BAR,
      index: 0,
      node: {
        id: "never-mapped-node",
        parentId: BAR,
        title: "Stranger",
        url: "https://stranger.example/",
      },
    });

    await flushPending();

    expect(update).not.toHaveBeenCalled();
  });

  it("onChanged for an unmapped node skips the GitHub round-trip entirely", async () => {
    // Issue #8: when onChanged fires for a node with no ULID mapping, the
    // previous behavior called client.update() with a no-op mutate — a wasted
    // network round-trip. The fix: filter unmapped update/remove events out
    // of the surviving batch before invoking the client.
    const update = vi.fn();
    const client = fakeClient({ update });

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const changeListener = (browser.bookmarks.onChanged.addListener as any).mock.calls[0]![0];
    changeListener("never-mapped-node", { title: "Whatever" });

    await flushPending();

    expect(update).not.toHaveBeenCalled();
  });

  // I5: onRemoved dispatch
  it("onRemoved for a mapped node soft-deletes the bookmark", async () => {
    let captured: BookmarksFile | null = null;
    const update = vi.fn(async (_p: string, mutate: any) => {
      const initial: BookmarksFile = {
        version: 1,
        updated_at: "x",
        bookmarks: [
          {
            id: "doomed-ulid",
            url: "https://example.com/doomed",
            title: "Doomed",
            folder: "",
            tags: [],
            added_at: "y",
            updated_at: "y",
            added_from: "chrome@other",
            deleted_at: null,
            notes: null,
          },
        ],
      };
      captured = mutate(initial);
      return { data: captured, sha: "s", etag: "" };
    });
    const client = fakeClient({ update });
    const idMap = await IdMap.load();
    idMap.set(asUlid("doomed-ulid"), asNodeId("node-doomed"));

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const removeListener = (browser.bookmarks.onRemoved.addListener as any).mock.calls[0]![0];
    removeListener("node-doomed", {
      parentId: BAR,
      index: 0,
      node: {
        id: "node-doomed",
        parentId: BAR,
        title: "Doomed",
        url: "https://example.com/doomed",
      },
    });

    await flushPending();

    expect(captured).not.toBeNull();
    expect(captured!.bookmarks[0]!.deleted_at).not.toBeNull();
  });

  describe("deleting a bookmark that has no remote entry", () => {
    const emptyRemote: BookmarksFile = { version: 1, updated_at: "x", bookmarks: [] };

    /** Register listeners over an empty bookmarks.json; node-gone is mapped to an entry that isn't in it. */
    async function setup() {
      const seen: { next?: BookmarksFile; message?: string } = {};
      const update = vi.fn(
        async (_p: string, mutate: (f: BookmarksFile) => BookmarksFile, message: (next: BookmarksFile) => string) => {
          seen.next = mutate(emptyRemote);
          seen.message = message(seen.next);
          return { data: seen.next, sha: "s", etag: "" };
        },
      );
      const idMap = await IdMap.load();
      idMap.set(asUlid("gone-ulid"), asNodeId("node-gone"));
      registerListeners({
        getClient: async () => fakeClient({ update }),
        getIdMap: async () => idMap,
        getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
        getSource: async () => source,
      });
      const mocks = browser.bookmarks as any;
      const fireRemoved = mocks.onRemoved.addListener.mock.calls[0]![0];
      return {
        seen,
        idMap,
        created: mocks.onCreated.addListener.mock.calls[0]![0],
        removed: (nodeId: string, url: string) =>
          fireRemoved(nodeId, { parentId: BAR, index: 0, node: { id: nodeId, parentId: BAR, title: "t", url } }),
      };
    }

    it("doesn't fail the flush, changes nothing remotely, and drops the stale mapping", async () => {
      // e.g. the trash was emptied in the web UI before this device polled,
      // or bookmarks.json was edited by hand.
      const { seen, idMap, removed } = await setup();

      removed("node-gone", "https://gone.example/");

      await expect(flushPending()).resolves.toBeUndefined();
      expect(seen.next).toBe(emptyRemote); // untouched, so nothing is written
      expect(idMap.ulidForNode(asNodeId("node-gone"))).toBeUndefined();
    });

    it("doesn't hold up the other changes in the batch", async () => {
      const { seen, created, removed } = await setup();

      removed("node-gone", "https://gone.example/");
      created("node-new", { id: "node-new", parentId: BAR, title: "New", url: "https://new.example/" });

      await flushPending();

      expect(seen.next!.bookmarks.map((b) => b.url)).toEqual(["https://new.example/"]);
      expect(seen.message).toBe("sync 1 change(s) from chrome@ABCDE12F");
    });

    it("leaves the queue empty, so the next flush isn't a retry of the same batch", async () => {
      const { removed } = await setup();
      removed("node-gone", "https://gone.example/");
      await flushPending();

      const update = vi.fn();
      registerListeners({
        getClient: async () => fakeClient({ update }),
        getIdMap: async () => IdMap.load(),
        getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
        getSource: async () => source,
      });
      await flushPending();

      expect(update).not.toHaveBeenCalled();
    });

    it("leaves an entry another device already deleted exactly as it is", async () => {
      const tombstoned: BookmarksFile = {
        version: 1,
        updated_at: "x",
        bookmarks: [{
          id: "gone-ulid",
          url: "https://gone.example/",
          title: "Gone",
          folder: "",
          tags: [],
          added_at: "2026-05-01T00:00:00Z",
          updated_at: "2026-05-02T00:00:00Z",
          added_from: "firefox@other",
          deleted_at: "2026-05-02T00:00:00Z",
          notes: null,
        }],
      };
      let next: BookmarksFile | null = null;
      const update = vi.fn(async (_p: string, mutate: any) => {
        next = mutate(tombstoned);
        return { data: next, sha: "s", etag: "" };
      });
      const idMap = await IdMap.load();
      idMap.set(asUlid("gone-ulid"), asNodeId("node-gone"));
      registerListeners({
        getClient: async () => fakeClient({ update }),
        getIdMap: async () => idMap,
        getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
        getSource: async () => source,
      });
      const fireRemoved = (browser.bookmarks.onRemoved.addListener as any).mock.calls[0]![0];
      fireRemoved("node-gone", {
        parentId: BAR, index: 0,
        node: { id: "node-gone", parentId: BAR, title: "Gone", url: "https://gone.example/" },
      });

      await flushPending();

      // Untouched: deleted_at keeps the first device's timestamp and nothing is written.
      expect(next).toBe(tombstoned);
      expect(idMap.ulidForNode(asNodeId("node-gone"))).toBeUndefined();
    });

    it("handles a bookmarklet created and deleted before it could sync", async () => {
      // The create is skipped (unsafe scheme), so the delete has nothing to tombstone.
      const { seen, created, removed } = await setup();

      created("node-js", { id: "node-js", parentId: BAR, title: "Bookmarklet", url: "javascript:void(0)" });
      removed("node-js", "javascript:void(0)");

      await expect(flushPending()).resolves.toBeUndefined();
      expect(seen.next).toBe(emptyRemote);
    });
  });

  it("onRemoved for a suppressed URL is filtered out (no update)", async () => {
    const update = vi.fn();
    const client = fakeClient({ update });
    const idMap = await IdMap.load();
    idMap.set(asUlid("ulid-x"), asNodeId("node-x"));
    const { suppress: doSuppress } = await import("../src/lib/suppression.js");
    doSuppress("https://suppressed.example/");

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const removeListener = (browser.bookmarks.onRemoved.addListener as any).mock.calls[0]![0];
    removeListener("node-x", {
      parentId: BAR,
      index: 0,
      node: {
        id: "node-x",
        parentId: BAR,
        title: "Sup",
        url: "https://suppressed.example/",
      },
    });

    await flushPending();

    expect(update).not.toHaveBeenCalled();
  });

  it("onRemoved for a folder (no URL) is ignored", async () => {
    const update = vi.fn();
    const client = fakeClient({ update });

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const removeListener = (browser.bookmarks.onRemoved.addListener as any).mock.calls[0]![0];
    removeListener("folder-node", {
      parentId: BAR,
      index: 0,
      node: { id: "folder-node", parentId: BAR, title: "A Folder" }, // no url
    });

    await flushPending();

    expect(update).not.toHaveBeenCalled();
  });

  it("applyBatch skips create events with unsafe URL scheme", async () => {
    let captured: BookmarksFile | null = null;
    const update = vi.fn(async (_p: string, mutate: any) => {
      captured = mutate({ version: 1, updated_at: "x", bookmarks: [] });
      return { data: captured, sha: "s", etag: "" };
    });
    const client = fakeClient({ update });

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    // Fire two creates: one unsafe, one safe.
    createListener("node-unsafe", {
      id: "node-unsafe",
      parentId: BAR,
      title: "Evil",
      url: "javascript:alert(1)",
    });
    createListener("node-safe", {
      id: "node-safe",
      parentId: BAR,
      title: "Safe",
      url: "https://safe.example/",
    });

    await flushPending();

    // client.update must have been called (the safe bookmark survives)
    expect(update).toHaveBeenCalledTimes(1);
    expect(captured).not.toBeNull();
    const urls = captured!.bookmarks.map((b: any) => b.url);
    expect(urls).toContain("https://safe.example/");
    expect(urls).not.toContain("javascript:alert(1)");
  });

  it("applyBatch skips update events that set an unsafe URL", async () => {
    let captured: BookmarksFile | null = null;
    const safeBookmark = {
      id: "existing-ulid",
      url: "https://example.com/",
      title: "Original",
      folder: "",
      tags: [],
      added_at: "y",
      updated_at: "y",
      added_from: "chrome@other",
      deleted_at: null,
      notes: null,
    };
    const update = vi.fn(async (_p: string, mutate: any) => {
      const initial: BookmarksFile = { version: 1, updated_at: "x", bookmarks: [safeBookmark] };
      captured = mutate(initial);
      return { data: captured, sha: "s", etag: "" };
    });
    const client = fakeClient({ update });
    const idMap = await IdMap.load();
    idMap.set(asUlid("existing-ulid"), asNodeId("node-existing"));

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => idMap,
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const changeListener = (browser.bookmarks.onChanged.addListener as any).mock.calls[0]![0];
    // User edits the bookmark URL to an unsafe value.
    changeListener("node-existing", { url: "javascript:evil()" });

    await flushPending();

    // The update was skipped — client.update should not have been called because
    // the only surviving event (the unsafe URL update) was dropped inside applyBatch.
    // Either the event is filtered entirely (no call) OR the URL is absent from the result.
    if (update.mock.calls.length > 0) {
      expect(captured).not.toBeNull();
      const bm = captured!.bookmarks[0]!;
      expect(bm.url).not.toBe("javascript:evil()");
      expect(bm.url).toBe("https://example.com/");
    } else {
      expect(update).not.toHaveBeenCalled();
    }
  });

  it("applies exponential backoff after a flush failure", async () => {
    const update = vi.fn();
    // Make the first flush fail
    update.mockRejectedValueOnce(new Error("boom"));
    // Second flush succeeds
    update.mockResolvedValueOnce({ data: { version: 1, updated_at: "x", bookmarks: [] }, sha: "s", etag: "" });
    const client = fakeClient({ update });

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    createListener("node-1", {
      id: "node-1",
      parentId: BAR,
      title: "T",
      url: "https://example.com/x",
    });

    // First debounce window (500ms) elapses → first flush fails
    await vi.advanceTimersByTimeAsync(600);
    expect(update).toHaveBeenCalledTimes(1);

    // Re-schedule should be 1s (500ms * 2^1 = 1000ms) — advance by less and assert no second call yet
    await vi.advanceTimersByTimeAsync(800);
    expect(update).toHaveBeenCalledTimes(1);

    // Advance past the backoff threshold
    await vi.advanceTimersByTimeAsync(400);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("clears gitmarks:lastError after a successful flush", async () => {
    // Seed an error
    await browser.storage.local.set({
      "gitmarks:lastError": { when: 1, message: "old", source: "flush" },
    });

    const update = vi.fn(async (_p: string, mutate: any) => ({
      data: mutate({ version: 1, updated_at: "x", bookmarks: [] }),
      sha: "s",
      etag: "",
    }));
    const client = fakeClient({ update });

    registerListeners({
      getClient: async () => client,
      getIdMap: async () => IdMap.load(),
      getBarOtherIds: async () => ({ bar: BAR, other: OTHER }),
      getSource: async () => source,
    });

    const createListener = (browser.bookmarks.onCreated.addListener as any).mock.calls[0]![0];
    createListener("node-1", {
      id: "node-1",
      parentId: BAR,
      title: "T",
      url: "https://example.com/y",
    });

    // Advance past the debounce window to trigger runFlush (which clears the error key on success)
    await vi.advanceTimersByTimeAsync(600);

    const stored = await browser.storage.local.get("gitmarks:lastError");
    expect(stored["gitmarks:lastError"]).toBeUndefined();
  });
});
