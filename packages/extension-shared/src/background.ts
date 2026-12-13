import browser from "webextension-polyfill";
import { GitHubClient } from "@gitmarks/core";
import { loadSettings, type Settings, SETTINGS_KEY } from "./lib/settings.js";
import { getWriteSource } from "./lib/machine-id.js";
import { IdMap } from "./lib/id-mapping.js";
import { reconcile } from "./lib/reconcile.js";
import { registerListeners } from "./lib/listeners.js";
import { applyRemoteChanges } from "./lib/apply-remote.js";
import { findRootIds } from "./lib/bookmark-roots.js";
import {
  runMaybeReconcile,
  runPollRemoteOnce,
  toEtag,
  isSettingsChange,
} from "./lib/background-core.js";

const RECONCILE_INTERVAL_MS = 60 * 60 * 1000;
const POLL_ALARM_NAME = "gitmarks:poll";
const RECONCILED_AT_KEY = "gitmarks:lastReconciledAt";
const LAST_ETAG_KEY = "gitmarks:bookmarksEtag";

let cachedBarId: string | null = null;
let cachedOtherId: string | null = null;

async function getBarOtherIds(): Promise<{ bar: string; other: string }> {
  if (cachedBarId != null && cachedOtherId != null) {
    return { bar: cachedBarId, other: cachedOtherId };
  }
  const tree = await browser.bookmarks.getTree();
  const root = tree[0];
  if (root?.children == null) {
    throw new Error("unexpected bookmarks tree shape");
  }
  // Cross-browser: by `folderType` on Chromium 134+ (ids vary — Edge's "Other
  // favorites" was "375"), by id on Firefox ("toolbar_____"/"unfiled_____").
  const { bar, other } = findRootIds(root.children);
  cachedBarId = bar;
  cachedOtherId = other;
  return { bar, other };
}

function buildClient(settings: Settings): GitHubClient {
  return new GitHubClient({
    owner: settings.owner,
    repo: settings.repo,
    token: settings.token,
    branch: settings.branch,
  });
}

async function maybeReconcile(): Promise<void> {
  const settings = await loadSettings();
  if (settings == null) return;

  const stored = await browser.storage.local.get(RECONCILED_AT_KEY);
  const lastReconciledAt = typeof stored[RECONCILED_AT_KEY] === "number"
    ? (stored[RECONCILED_AT_KEY] as number)
    : 0;

  await runMaybeReconcile({
    now: Date.now(),
    lastReconciledAt,
    reconcileIntervalMs: RECONCILE_INTERVAL_MS,
    runReconcile: async () => {
      const { bar, other } = await getBarOtherIds();
      const client = buildClient(settings);
      const idMap = await IdMap.load();
      const source = await getWriteSource();
      const nowIso = new Date().toISOString();
      await reconcile(client, idMap, bar, other, source, nowIso, settings.stripTrackingParams);
    },
    setStorage: (items) => browser.storage.local.set(items),
    removeStorage: (key) => browser.storage.local.remove(key),
  });
}

async function pollRemoteOnce(): Promise<void> {
  const settings = await loadSettings();
  if (settings == null) return;
  const client = buildClient(settings);
  const stored = await browser.storage.local.get(LAST_ETAG_KEY);
  const rawEtag = stored[LAST_ETAG_KEY];
  const etag = typeof rawEtag === "string" ? toEtag(rawEtag) : null;

  await runPollRemoteOnce({
    etag,
    now: Date.now(),
    client,
    applyRemote: async (data) => {
      const { bar, other } = await getBarOtherIds();
      const idMap = await IdMap.load();
      await applyRemoteChanges(data, idMap, bar, other);
    },
    setStorage: (items) => browser.storage.local.set(items),
    removeStorage: (key) => browser.storage.local.remove(key),
  });
}

registerListeners({
  getClient: async () => {
    const s = await loadSettings();
    if (s == null) throw new Error("no settings");
    return buildClient(s);
  },
  getIdMap: async () => IdMap.load(),
  getBarOtherIds,
  getSource: getWriteSource,
  getStripTrackingParams: async () => {
    const s = await loadSettings();
    return s?.stripTrackingParams ?? false;
  },
});

browser.alarms.create(POLL_ALARM_NAME, { periodInMinutes: 5 });
browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === POLL_ALARM_NAME) {
    void pollRemoteOnce();
  }
});

// Reconcile when settings are saved (setup completed or repo switched) so the
// user's existing bookmarks import within seconds, instead of waiting for the
// next cold-start. Registered at top level so the SW wakes for this event even
// when terminated. Clearing the staleness stamp forces the run (and makes a
// repo switch re-import); loadSettings() returns null on sign-out, so
// maybeReconcile no-ops safely when settings are cleared.
browser.storage.onChanged.addListener((changes, areaName) => {
  if (!isSettingsChange(areaName, changes, SETTINGS_KEY)) return;
  void (async () => {
    await browser.storage.local.remove(RECONCILED_AT_KEY);
    await maybeReconcile();
  })();
});

// Explicit lifecycle triggers — more reliable than relying solely on top-level
// evaluation. onInstalled fires on install/update; onStartup on browser launch.
browser.runtime.onInstalled.addListener(() => void maybeReconcile());
browser.runtime.onStartup.addListener(() => void maybeReconcile());

void maybeReconcile();
