import browser from "webextension-polyfill";
import type { Bookmarks } from "webextension-polyfill";
import type {
  Bookmark,
  BookmarksFile,
  GitHubClient,
} from "@gitmarks/core";
import {
  addBookmark,
  isSafeBookmarkUrl,
  newUlid,
  normalizeUrl,
  softDeleteBookmark,
  updateBookmark,
} from "@gitmarks/core";
import { type IdMap, asUlid, asNodeId } from "./id-mapping.js";
import { isSuppressed, isNodeSuppressed } from "./suppression.js";
import { updateBookmarksOrBootstrap } from "./bookmarks-file.js";
import { LAST_ERROR_KEY, type LastErrorRecord } from "./background-core.js";
import { urlKey } from "./reconcile.js";
import type { WriteSource } from "./write-source.js";

const DEBOUNCE_MS = 500;
const MAX_BACKOFF_MS = 60_000;

type Pending =
  | { kind: "create"; nodeId: string; url: string; title: string }
  | { kind: "update"; nodeId: string; url: string; title?: string }
  | { kind: "update"; nodeId: string; url?: string; title: string }
  | { kind: "remove"; nodeId: string; url: string };

export interface ListenerDeps {
  getClient: () => Promise<GitHubClient>;
  getIdMap: () => Promise<IdMap>;
  getBarOtherIds: () => Promise<{ bar: string; other: string }>;
  /** `<browser>@<machineId>` of this install, for `added_from` and commit messages. */
  getSource: () => Promise<WriteSource>;
  /** Defaults to false if not provided (preserves current behavior in tests). */
  getStripTrackingParams?: () => Promise<boolean>;
}

let pending: Pending[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let deps: ListenerDeps | null = null;
let flushing = false;
let pendingReschedule = false;
let consecutiveFailures = 0;

export function __resetForTest(): void {
  pending = [];
  if (timer != null) {
    clearTimeout(timer);
    timer = null;
  }
  deps = null;
  flushing = false;
  pendingReschedule = false;
  consecutiveFailures = 0;
}

export function registerListeners(d: ListenerDeps): void {
  deps = d;
  browser.bookmarks.onCreated.addListener(onCreated);
  browser.bookmarks.onChanged.addListener(onChanged);
  browser.bookmarks.onMoved.addListener(onMoved);
  browser.bookmarks.onRemoved.addListener(onRemoved);
}

function schedule(): void {
  if (timer != null) return;
  if (flushing) {
    pendingReschedule = true;
    return;
  }
  const delay = consecutiveFailures === 0
    ? DEBOUNCE_MS
    : Math.min(DEBOUNCE_MS * 2 ** consecutiveFailures, MAX_BACKOFF_MS);
  timer = setTimeout(() => {
    timer = null;
    void runFlush();
  }, delay);
}

async function runFlush(): Promise<void> {
  flushing = true;
  try {
    await flushPending();
    consecutiveFailures = 0;
    await browser.storage.local.remove(LAST_ERROR_KEY);
  } catch (err) {
    consecutiveFailures += 1;
    console.error(
      `[gitmarks] flushPending failed (attempt ${consecutiveFailures}); pending edits remain queued`,
      err,
    );
    const record: LastErrorRecord = {
      when: Date.now(),
      message: err instanceof Error ? err.message : String(err),
      source: "flush",
      kind: "unknown",
    };
    await browser.storage.local.set({ [LAST_ERROR_KEY]: record });
  } finally {
    flushing = false;
    if (pendingReschedule || pending.length > 0) {
      pendingReschedule = false;
      schedule();
    }
  }
}

function onCreated(_id: string, node: Bookmarks.BookmarkTreeNode): void {
  if (node.url == null || node.url.length === 0) return;
  pending.push({
    kind: "create",
    nodeId: node.id,
    url: node.url,
    title: node.title,
  });
  schedule();
}

function onChanged(id: string, changeInfo: Bookmarks.OnChangedChangeInfoType): void {
  // Type note: the polyfill types `title: string` (required) on this payload,
  // but Chrome's runtime omits it on URL-only changes. The undefined checks
  // below are load-bearing despite the type — don't "clean up" the dead branch
  // or rename sync silently breaks.
  const url = changeInfo.url;
  const title = changeInfo.title as string | undefined;
  if (url === undefined && title === undefined) return;
  if (url !== undefined && title !== undefined) {
    pending.push({ kind: "update", nodeId: id, url, title });
  } else if (url !== undefined) {
    pending.push({ kind: "update", nodeId: id, url });
  } else if (title !== undefined) {
    pending.push({ kind: "update", nodeId: id, title });
  }
  schedule();
}

function onMoved(_id: string, _moveInfo: Bookmarks.OnMovedMoveInfoType): void {
  // Folder moves are intentionally not pushed from the listener; the periodic reconcile catches folder drift.
}

function onRemoved(id: string, removeInfo: Bookmarks.OnRemovedRemoveInfoType): void {
  // Only sync bookmarks (URL-bearing nodes), not folders.
  if (removeInfo.node.url == null || removeInfo.node.url.length === 0) return;
  pending.push({ kind: "remove", nodeId: id, url: removeInfo.node.url });
  schedule();
}

export async function flushPending(): Promise<void> {
  if (deps == null) throw new Error("listeners not registered");
  if (pending.length === 0) return;

  const batch = pending.slice();  // snapshot, but don't clear yet

  const idMap = await deps.getIdMap();
  const source = await deps.getSource();
  const stripTrackingParams = (await deps.getStripTrackingParams?.()) ?? false;
  const nowIso = new Date().toISOString();

  // A node that has a create event in this same batch should accept
  // subsequent update/remove events for it, even though it isn't in the
  // id map yet — the create will mint a ULID inside applyBatch and the
  // update/remove can chain through createUlids (issue #19).
  const createdNodeIds = new Set<string>();
  for (const p of batch) {
    if (p.kind === "create") createdNodeIds.add(p.nodeId);
  }

  const surviving = batch.filter((p) => {
    if (p.kind === "create") return !isSuppressed(p.url);
    // Updates and removes against an unmapped node would no-op inside the
    // mutate fn; skip them now so we don't invoke client.update with nothing
    // to do (issue #8). Exception: a node being created in this same batch
    // is "about to be mapped" — accept it.
    if (p.kind === "update") {
      const mappedOrCreating =
        idMap.ulidForNode(asNodeId(p.nodeId)) != null ||
        createdNodeIds.has(p.nodeId);
      if (!mappedOrCreating) return false;
      // NodeId-suppression catches title-only echoes from apply-remote.update
      // (changeInfo.url is undefined for title-only changes — issue #18 A).
      if (isNodeSuppressed(p.nodeId)) return false;
      return p.url == null || !isSuppressed(p.url);
    }
    if (p.kind === "remove") {
      const mappedOrCreating =
        idMap.ulidForNode(asNodeId(p.nodeId)) != null ||
        createdNodeIds.has(p.nodeId);
      if (!mappedOrCreating) return false;
      if (isNodeSuppressed(p.nodeId)) return false;
      return !isSuppressed(p.url);
    }
    return true;
  });
  if (surviving.length === 0) {
    // Suppression dropped the whole batch. Clear only that batch: events that
    // arrived during the awaits above are behind it in the queue and must stay.
    pending = pending.slice(batch.length);
    return;
  }

  const client = await deps.getClient();

  // Pre-assign ULIDs for creates so the mutate fn passed to updateBookmarksOrBootstrap
  // stays pure across its bootstrap + 409 retries (otherwise newUlid() would mint
  // a different ULID on each invocation).
  const createUlids = new Map<string, string>();
  for (const event of surviving) {
    if (event.kind === "create" && idMap.ulidForNode(asNodeId(event.nodeId)) == null) {
      createUlids.set(event.nodeId, newUlid());
    }
  }

  // Track which mappings need updating after a successful write.
  const toAdd: Array<{ ulid: string; nodeId: string }> = [];
  const toRemove: string[] = [];  // plain string nodeIds; branded inside loop
  // ULIDs of the entries the latest mutator run actually added, edited or
  // deleted. Events can turn out to be no-ops against the remote file (a
  // rename to the title it already has, an edit to an entry that is gone), so
  // this — not the number of events — is what the commit message reports.
  const changed = new Set<string>();

  await updateBookmarksOrBootstrap(
    client,
    (current) => {
      toAdd.length = 0;
      toRemove.length = 0;
      changed.clear();
      // When no event changes anything, applyBatch returns `current` itself
      // and nothing is written.
      return applyBatch(current, surviving, idMap, createUlids, source, nowIso, stripTrackingParams, toAdd, toRemove, changed);
    },
    () => `sync ${changed.size} change(s) from ${source}`,
    source,
    nowIso,
  );

  // Only after the update succeeds: apply id-map side effects and clear pending.
  for (const { ulid, nodeId } of toAdd) {
    idMap.set(asUlid(ulid), asNodeId(nodeId));
  }
  for (const nodeId of toRemove) {
    idMap.removeByNode(asNodeId(nodeId));
  }
  await idMap.save();
  // Remove only the events we actually processed; new events arrived during
  // the await are preserved.
  pending = pending.slice(batch.length);
}

function applyBatch(
  initial: BookmarksFile,
  batch: Pending[],
  idMap: IdMap,
  createUlids: Map<string, string>,
  source: WriteSource,
  nowIso: string,
  stripTrackingParams: boolean,
  toAdd: Array<{ ulid: string; nodeId: string }>,
  toRemove: string[],
  changed: Set<string>,
): BookmarksFile {
  let file = initial;

  // The entry each node created in this batch ended up as — its own new one,
  // or an existing one it adopted — for the update/remove events that follow
  // it. The id map itself only changes after a successful write (issue #19).
  const landedAs = new Map<string, string>(); // nodeId → ulid
  const ulidOf = (nodeId: string): string | undefined =>
    idMap.ulidForNode(asNodeId(nodeId)) ?? landedAs.get(nodeId);
  // Entries a node in this batch has been bound to, so two creates for one
  // URL can't both claim the same entry.
  const claimed = new Set<string>();

  // First active entry per normalized URL, built on first use (most batches
  // have no create) and kept in step with the edits below.
  let byUrl: Map<string, string> | null = null;
  const activeByUrl = (): Map<string, string> => {
    if (byUrl == null) {
      byUrl = new Map();
      for (const b of file.bookmarks) {
        if (b.deleted_at != null) continue;
        const k = urlKey(b.url, stripTrackingParams);
        if (k != null && !byUrl.has(k)) byUrl.set(k, b.id);
      }
    }
    return byUrl;
  };
  // No-ops until the index has been built: it is built from `file` as it
  // stands at that point, edits included.
  const forgetUrl = (url: string, ulid: string): void => {
    const k = urlKey(url, stripTrackingParams);
    if (k != null && byUrl?.get(k) === ulid) byUrl.delete(k);
  };
  const rememberUrl = (key: string, ulid: string): void => {
    if (byUrl != null && !byUrl.has(key)) byUrl.set(key, ulid);
  };

  for (const event of batch) {
    if (event.kind === "create") {
      if (!isSafeBookmarkUrl(event.url)) {
        console.warn("[gitmarks] skipping create event with unsafe URL scheme", { url: event.url });
        continue;
      }
      // Skip if already mapped — a previous batch already created the remote entry;
      // treat duplicate create events as no-ops.
      const id = createUlids.get(event.nodeId);
      if (id == null) continue;
      const url = normalizeUrl(event.url, { stripTrackingParams });
      // The page may already be saved: from the popup, or by another device,
      // and not yet mirrored into the local tree by the poll. Adding a second
      // entry would duplicate it, so bind this node to the one that is there
      // (as the popup save and reconcile do). If that entry already belongs
      // to another local bookmark, this node is a local duplicate and is left
      // alone — the first local bookmark per URL is the synced one.
      const twinId = activeByUrl().get(url);
      if (twinId != null) {
        if (idMap.nodeForUlid(asUlid(twinId)) == null && !claimed.has(twinId)) {
          toAdd.push({ ulid: twinId, nodeId: event.nodeId });
          landedAs.set(event.nodeId, twinId);
          claimed.add(twinId);
        }
        continue;
      }
      const bm: Bookmark = {
        id,
        url,
        title: event.title,
        folder: "",
        tags: [],
        added_at: nowIso,
        updated_at: nowIso,
        added_from: source,
        deleted_at: null,
        notes: null,
      };
      file = addBookmark(file, bm, nowIso);
      toAdd.push({ ulid: id, nodeId: event.nodeId });
      changed.add(id);
      landedAs.set(event.nodeId, id);
      claimed.add(id);
      activeByUrl().set(url, id);
    } else if (event.kind === "update") {
      const ulid = ulidOf(event.nodeId);
      if (ulid == null) continue;
      const existing = file.bookmarks.find((b) => b.id === ulid);
      if (existing == null) continue;
      const patch: Partial<Omit<Bookmark, "id">> = {};
      if ("url" in event && event.url !== undefined) {
        if (!isSafeBookmarkUrl(event.url)) {
          console.warn("[gitmarks] skipping update event with unsafe URL scheme", { url: event.url });
          continue;
        }
        const normalized = normalizeUrl(event.url, { stripTrackingParams });
        if (normalized !== existing.url) patch.url = normalized;
      }
      if ("title" in event && event.title !== undefined) {
        if (event.title !== existing.title) patch.title = event.title;
      }
      if (Object.keys(patch).length === 0) continue;
      if (patch.url != null && existing.deleted_at == null) {
        forgetUrl(existing.url, ulid);
        rememberUrl(patch.url, ulid);
      }
      file = updateBookmark(file, ulid, patch, nowIso);
      changed.add(ulid);
    } else if (event.kind === "remove") {
      const ulid = ulidOf(event.nodeId);
      if (ulid == null) continue;
      // The local node is gone whatever the remote file says, so drop its mapping.
      toRemove.push(event.nodeId);
      // The remote entry can already be gone too: trash emptied or tombstone
      // GC'd before this device polled, or bookmarks.json edited by hand.
      // softDeleteBookmark throws for a missing id, and a batch that throws
      // stays queued and fails again on every retry, blocking all later edits
      // behind it.
      const entry = file.bookmarks.find((b) => b.id === ulid);
      if (entry == null) continue;
      // Already deleted by another device: tombstoning it again would only
      // rewrite deleted_at (restarting its GC clock) under a commit of its own.
      if (entry.deleted_at != null) continue;
      forgetUrl(entry.url, ulid);
      file = softDeleteBookmark(file, ulid, nowIso);
      changed.add(ulid);
    }
  }
  return file;
}
