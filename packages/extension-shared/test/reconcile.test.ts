import { describe, it, expect, vi } from "vitest";
import type {
  BookmarksFile,
  GitHubClient,
  Bookmark,
} from "@gitmarks/core";
import { GitHubNotFoundError } from "@gitmarks/core";
import { reconcile } from "../src/lib/reconcile.js";
import { IdMap, asNodeId, asUlid } from "../src/lib/id-mapping.js";
import { writeSource } from "../src/lib/write-source.js";

const BAR = "bar-id";
const OTHER = "other-id";
const source = writeSource("chrome", "ABCDE12F");
const nowIso = "2026-05-23T00:00:00Z";

function fakeClient(over: any): GitHubClient {
  return over as GitHubClient;
}

function bm(over: Partial<Bookmark>): Bookmark {
  return {
    id: "u1",
    url: "https://example.com/",
    title: "Example",
    folder: "",
    tags: [],
    added_at: nowIso,
    updated_at: nowIso,
    added_from: "chrome@elsewhere",
    deleted_at: null,
    notes: null,
    ...over,
  };
}

describe("reconcile", () => {
  it("creates a new chrome bookmark for a remote-only entry", async () => {
    const remote: BookmarksFile = {
      version: 1,
      updated_at: nowIso,
      bookmarks: [bm({ id: "u1", url: "https://remote.example/" })],
    };
    const update = vi.fn(async (_p: string, mutate: any) => {
      const next = mutate(remote);
      return { data: next, sha: "s", etag: "" };
    });
    const read = vi.fn(async () => ({ data: remote, sha: "s0", etag: "" }));
    const client = fakeClient({ read, update });

    (browser.bookmarks.getTree as any).mockResolvedValueOnce([
      { id: "root", children: [
        { id: BAR, title: "Bookmarks Bar", children: [] },
        { id: OTHER, title: "Other Bookmarks", children: [] },
      ] },
    ]);

    const idMap = await IdMap.load();
    await reconcile(client, idMap, BAR, OTHER, source, nowIso);

    expect(browser.bookmarks.create).toHaveBeenCalledWith({
      parentId: BAR,
      title: "Example",
      url: "https://remote.example/",
    });
  });

  it("pushes a local-only bookmark to remote", async () => {
    const remote: BookmarksFile = {
      version: 1,
      updated_at: nowIso,
      bookmarks: [],
    };
    let written: BookmarksFile | null = null;
    const read = vi.fn(async () => ({ data: remote, sha: "s0", etag: "" }));
    const update = vi.fn(async (_p: string, mutate: any) => {
      written = mutate(remote);
      return { data: written, sha: "s1", etag: "" };
    });
    const client = fakeClient({ read, update });

    (browser.bookmarks.getTree as any).mockResolvedValueOnce([
      { id: "root", children: [
        { id: BAR, title: "Bookmarks Bar", children: [
          { id: "node-1", parentId: BAR, title: "Local", url: "https://local.example/" },
        ] },
        { id: OTHER, title: "Other Bookmarks", children: [] },
      ] },
    ]);

    const idMap = await IdMap.load();
    await reconcile(client, idMap, BAR, OTHER, source, nowIso);

    expect(written).not.toBeNull();
    expect(written!.bookmarks.length).toBe(1);
    expect(written!.bookmarks[0]!.url).toBe("https://local.example/");
    expect(written!.bookmarks[0]!.added_from).toBe("chrome@ABCDE12F");
    expect(idMap.nodeForUlid(asUlid(written!.bookmarks[0]!.id))).toBe("node-1");
  });

  it("attributes uploaded bookmarks and the commit to the browser that reconciled", async () => {
    const remote: BookmarksFile = { version: 1, updated_at: nowIso, bookmarks: [] };
    let written: BookmarksFile | null = null;
    const read = vi.fn(async () => ({ data: remote, sha: "s0", etag: "" }));
    const update = vi.fn(async (_p: string, mutate: any, _message: string) => {
      written = mutate(remote);
      return { data: written, sha: "s1", etag: "" };
    });

    (browser.bookmarks.getTree as any).mockResolvedValueOnce([
      { id: "root", children: [
        { id: BAR, title: "Bookmarks Toolbar", children: [
          { id: "node-1", parentId: BAR, title: "Local", url: "https://local.example/" },
        ] },
        { id: OTHER, title: "Other Bookmarks", children: [] },
      ] },
    ]);

    await reconcile(
      fakeClient({ read, update }),
      await IdMap.load(),
      BAR,
      OTHER,
      writeSource("firefox", "ABCDE12F"),
      nowIso,
    );

    expect(written!.bookmarks[0]!.added_from).toBe("firefox@ABCDE12F");
    expect(update.mock.calls[0]![2]).toBe("initial reconciliation from firefox@ABCDE12F");
  });

  it("does nothing when local and remote already agree by URL", async () => {
    const remote: BookmarksFile = {
      version: 1,
      updated_at: nowIso,
      bookmarks: [bm({ id: "u-existing", url: "https://shared.example/" })],
    };
    const read = vi.fn(async () => ({ data: remote, sha: "s0", etag: "" }));
    const update = vi.fn();
    const client = fakeClient({ read, update });

    (browser.bookmarks.getTree as any).mockResolvedValueOnce([
      { id: "root", children: [
        { id: BAR, title: "Bookmarks Bar", children: [
          { id: "node-existing", parentId: BAR, title: "Shared", url: "https://shared.example/" },
        ] },
        { id: OTHER, title: "Other Bookmarks", children: [] },
      ] },
    ]);

    const idMap = await IdMap.load();
    await reconcile(client, idMap, BAR, OTHER, source, nowIso);

    expect(browser.bookmarks.create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(idMap.nodeForUlid(asUlid("u-existing"))).toBe("node-existing");
  });

  it("does not upload local bookmarks with unsafe URL schemes", async () => {
    const remote: BookmarksFile = {
      version: 1,
      updated_at: nowIso,
      bookmarks: [],
    };
    let written: BookmarksFile | null = null;
    const read = vi.fn(async () => ({ data: remote, sha: "s0", etag: "" }));
    const update = vi.fn(async (_p: string, mutate: any) => {
      written = mutate(remote);
      return { data: written, sha: "s1", etag: "" };
    });
    const client = fakeClient({ read, update });

    (browser.bookmarks.getTree as any).mockResolvedValueOnce([
      { id: "root", children: [
        { id: BAR, title: "Bookmarks Bar", children: [
          { id: "node-safe", parentId: BAR, title: "Safe", url: "https://safe.example/" },
          { id: "node-evil", parentId: BAR, title: "Evil", url: "javascript:evil()" },
        ] },
        { id: OTHER, title: "Other Bookmarks", children: [] },
      ] },
    ]);

    const idMap = await IdMap.load();
    await reconcile(client, idMap, BAR, OTHER, source, nowIso);

    // The safe bookmark is uploaded; the unsafe one is silently dropped.
    expect(written).not.toBeNull();
    const urls = written!.bookmarks.map((b) => b.url);
    expect(urls).toContain("https://safe.example/");
    expect(urls).not.toContain("javascript:evil()");
  });

  it("does not pre-map idMap entries for unsafe-URL remote bookmarks", async () => {
    // An attacker-controlled remote file has an unsafe URL. A local bookmark
    // happens to have the same URL. Without the fix the idMap pre-mapping loop
    // would create a phantom mapping, then applyRemoteChanges would skip the
    // entry (URL guard) but idMap.save() would persist the phantom mapping,
    // enabling a later tombstone to delete the user's local bookmark.
    const remote: BookmarksFile = {
      version: 1,
      updated_at: nowIso,
      bookmarks: [bm({ id: "evil-ulid", url: "javascript:evil()" })],
    };
    const read = vi.fn(async () => ({ data: remote, sha: "s0", etag: "" }));
    const update = vi.fn();
    const client = fakeClient({ read, update });

    // Local tree has a bookmark at the same (unsafe) URL.
    (browser.bookmarks.getTree as any).mockResolvedValueOnce([
      { id: "root", children: [
        { id: BAR, title: "Bookmarks Bar", children: [
          { id: "node-victim", parentId: BAR, title: "Victim", url: "javascript:evil()" },
        ] },
        { id: OTHER, title: "Other Bookmarks", children: [] },
      ] },
    ]);

    const idMap = await IdMap.load();
    await reconcile(client, idMap, BAR, OTHER, source, nowIso);

    // No phantom mapping should have been created for the unsafe-URL remote entry.
    expect(idMap.nodeForUlid(asUlid("evil-ulid"))).toBeUndefined();
  });

  it("treats a 404 on read as an empty remote and pushes local-only bookmarks", async () => {
    // reconcile() handles the 404 from client.read() itself — it falls back to an
    // empty remote in-memory.  It then calls updateBookmarksOrBootstrap to push
    // local-only bookmarks; since client.update() succeeds immediately, client.write()
    // (the bootstrap path) is never triggered.
    const read = vi.fn(async () => {
      throw new GitHubNotFoundError("bookmarks.json");
    });
    let written: BookmarksFile | null = null;
    const write = vi.fn(async () => ({ sha: "s0", etag: "" }));
    const update = vi.fn(async (_p: string, mutate: any) => {
      written = mutate({ version: 1, updated_at: nowIso, bookmarks: [] });
      return { data: written, sha: "s1", etag: "" };
    });
    const client = fakeClient({ read, write, update });

    (browser.bookmarks.getTree as any).mockResolvedValueOnce([
      { id: "root", children: [
        { id: BAR, title: "Bookmarks Bar", children: [
          { id: "node-local", parentId: BAR, title: "Local", url: "https://local.example/" },
        ] },
        { id: OTHER, title: "Other Bookmarks", children: [] },
      ] },
    ]);

    const idMap = await IdMap.load();
    await reconcile(client, idMap, BAR, OTHER, source, nowIso);

    // update() is called to push the local-only bookmark to the (empty) remote.
    expect(update).toHaveBeenCalled();
    expect(written).not.toBeNull();
    expect(written!.bookmarks.length).toBe(1);
    expect(written!.bookmarks[0]!.url).toBe("https://local.example/");
    // write() is NOT called because update() succeeds on the first try
    // (the 404 was already handled by reconcile's own read-catch, not by update).
    expect(write).not.toHaveBeenCalled();
  });

  describe("duplicate prevention (URL normalization)", () => {
    const tree = (children: any[]) => [
      { id: "root", children: [
        { id: BAR, title: "Bookmarks Bar", children },
        { id: OTHER, title: "Other Bookmarks", children: [] },
      ] },
    ];

    it("matches a local trailing-slash / fragment URL to its normalized remote entry (no re-upload)", async () => {
      const remote: BookmarksFile = {
        version: 1,
        updated_at: nowIso,
        bookmarks: [
          bm({ id: "u-slash", url: "https://site.example/page" }),
          bm({ id: "u-frag", url: "https://site.example/doc" }),
        ],
      };
      const read = vi.fn(async () => ({ data: remote, sha: "s0", etag: "" }));
      const update = vi.fn();
      const client = fakeClient({ read, update });
      (browser.bookmarks.getTree as any).mockResolvedValueOnce(tree([
        { id: "n-slash", parentId: BAR, title: "Page", url: "https://site.example/page/" },
        { id: "n-frag", parentId: BAR, title: "Doc", url: "https://site.example/doc#intro" },
      ]));

      const idMap = await IdMap.load();
      await reconcile(client, idMap, BAR, OTHER, source, nowIso);

      expect(update).not.toHaveBeenCalled();
      expect(browser.bookmarks.create).not.toHaveBeenCalled();
      expect(idMap.nodeForUlid(asUlid("u-slash"))).toBe("n-slash");
      expect(idMap.nodeForUlid(asUlid("u-frag"))).toBe("n-frag");
    });

    it("is idempotent: a second run over its own output uploads nothing", async () => {
      let current: BookmarksFile = { version: 1, updated_at: nowIso, bookmarks: [] };
      const read = vi.fn(async () => ({ data: current, sha: "s", etag: "" }));
      const update = vi.fn(async (_p: string, mutate: any) => {
        current = mutate(current);
        return { data: current, sha: "s", etag: "" };
      });
      const client = fakeClient({ read, update });
      const local = [
        { id: "n1", parentId: BAR, title: "A", url: "https://a.example/x/" },
        { id: "n2", parentId: BAR, title: "B", url: "https://b.example/#top" },
      ];

      (browser.bookmarks.getTree as any).mockResolvedValueOnce(tree(local));
      await reconcile(client, await IdMap.load(), BAR, OTHER, source, nowIso);
      expect(current.bookmarks).toHaveLength(2);

      (browser.bookmarks.getTree as any).mockResolvedValueOnce(tree(local));
      await reconcile(client, await IdMap.load(), BAR, OTHER, source, nowIso);
      expect(current.bookmarks).toHaveLength(2);
      expect(update).toHaveBeenCalledTimes(1);
    });

    it("dedupes inside the mutator against a file that changed since the read", async () => {
      const readFile: BookmarksFile = { version: 1, updated_at: nowIso, bookmarks: [] };
      // Another device added the same URL between our read and our write.
      const latest: BookmarksFile = {
        version: 1,
        updated_at: nowIso,
        bookmarks: [bm({ id: "u-other", url: "https://race.example/a" })],
      };
      let written: BookmarksFile | null = null;
      const read = vi.fn(async () => ({ data: readFile, sha: "s0", etag: "" }));
      const update = vi.fn(async (_p: string, mutate: any) => {
        written = mutate(latest);
        return { data: written, sha: "s1", etag: "" };
      });
      const client = fakeClient({ read, update });
      (browser.bookmarks.getTree as any).mockResolvedValueOnce(tree([
        { id: "n1", parentId: BAR, title: "A", url: "https://race.example/a/" },
        { id: "n2", parentId: BAR, title: "New", url: "https://new.example/" },
      ]));

      await reconcile(client, await IdMap.load(), BAR, OTHER, source, nowIso);
      const urls = written!.bookmarks.map((b) => b.url);
      expect(urls).toEqual(["https://race.example/a", "https://new.example/"]);
    });

    describe("mapping after another device added the same URL first", () => {
      const readFile: BookmarksFile = { version: 1, updated_at: nowIso, bookmarks: [] };
      // What is on GitHub by the time we write: device B's entry for the URL.
      const latest: BookmarksFile = {
        version: 1,
        updated_at: nowIso,
        bookmarks: [bm({ id: "u-other", url: "https://race.example/a" })],
      };
      const read = vi.fn(async () => ({ data: readFile, sha: "s0", etag: "" }));

      it("maps the node to the entry that is there, not to an id it never uploaded", async () => {
        let written: BookmarksFile | null = null;
        const update = vi.fn(async (_p: string, mutate: any) => {
          written = mutate(latest);
          return { data: written, sha: "s1", etag: "" };
        });
        (browser.bookmarks.getTree as any).mockResolvedValueOnce(tree([
          { id: "n1", parentId: BAR, title: "A", url: "https://race.example/a/" },
          { id: "n2", parentId: BAR, title: "New", url: "https://new.example/" },
        ]));
        const idMap = await IdMap.load();

        await reconcile(fakeClient({ read, update }), idMap, BAR, OTHER, source, nowIso);

        const uploaded = written!.bookmarks.find((b) => b.url === "https://new.example/")!;
        expect(idMap.ulidForNode(asNodeId("n1"))).toBe("u-other");
        expect(idMap.ulidForNode(asNodeId("n2"))).toBe(uploaded.id);
        // Every mapping points at an entry that exists in the file.
        const ids = new Set(written!.bookmarks.map((b) => b.id));
        for (const node of ["n1", "n2"]) {
          expect(ids.has(idMap.ulidForNode(asNodeId(node))!)).toBe(true);
        }
      });

      it("writes nothing, and still maps, when the other device already added everything", async () => {
        let passedOn: BookmarksFile | null = null;
        const update = vi.fn(async (_p: string, mutate: any) => {
          passedOn = mutate(latest);
          return { data: passedOn, sha: "s1", etag: "" };
        });
        (browser.bookmarks.getTree as any).mockResolvedValueOnce(tree([
          { id: "n1", parentId: BAR, title: "A", url: "https://race.example/a/" },
        ]));
        const idMap = await IdMap.load();

        await reconcile(fakeClient({ read, update }), idMap, BAR, OTHER, source, nowIso);

        expect(passedOn).toBe(latest); // same object: no commit
        expect(idMap.ulidForNode(asNodeId("n1"))).toBe("u-other");
      });

      it("follows the replayed run when a 409 retry is what finds the other entry", async () => {
        const update = vi.fn(async (_p: string, mutate: any) => {
          mutate(readFile);              // attempt 1: adds our entry, then loses the race
          const final = mutate(latest);  // attempt 2: the URL is already there
          return { data: final, sha: "s1", etag: "" };
        });
        (browser.bookmarks.getTree as any).mockResolvedValueOnce(tree([
          { id: "n1", parentId: BAR, title: "A", url: "https://race.example/a/" },
        ]));
        const idMap = await IdMap.load();

        await reconcile(fakeClient({ read, update }), idMap, BAR, OTHER, source, nowIso);

        expect(idMap.ulidForNode(asNodeId("n1"))).toBe("u-other");
      });
    });
  });
});
