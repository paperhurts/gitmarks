import browser from "webextension-polyfill";
import {
  GitHubClient,
  bookmarksFileSchema,
  tagsFileSchema,
  canonicalTag,
  normalizeUrl,
  type Bookmark,
  type TagsFile,
} from "@gitmarks/core";
import { loadSettings, SettingsCorruptError } from "./lib/settings.js";
import { getWriteSource } from "./lib/machine-id.js";
import {
  saveBookmark,
  saveAllTabs,
  type SaveResult,
  type SaveAllTabsResult,
} from "./lib/save-flow.js";
import { applySaveResult, applySaveAllResult } from "./lib/save-result-view.js";
import { requestTabsPermission } from "./lib/tabs-permission.js";
import { TagInput } from "./lib/tag-input.js";
import { knownTags, suggestTags } from "./lib/tag-suggest.js";
import { BOOKMARKS_PATH } from "./lib/bookmarks-file.js";
import { wireWebUiLink } from "./lib/web-ui-link.js";
import {
  TAB_ACCESS_NOTE_SEEN_KEY,
  createTabAccessPrimer,
  isSafariExtensionUrl,
} from "./lib/tab-access-note.js";
import { countTabsWithoutAddress } from "./lib/tab-addresses.js";
import type { LastErrorRecord } from "./lib/background-core.js";

const root = document.getElementById("root");
if (root == null) throw new Error("#root not found");

// The footer link is present in every popup state, so wire it up front.
wireWebUiLink(document.querySelector<HTMLAnchorElement>("footer.weblink a"), {
  getURL: (path) => browser.runtime.getURL(path),
  openTab: (url) => browser.tabs.create({ url }),
  closePopup: () => window.close(),
});

async function getActiveTab(): Promise<browser.Tabs.Tab | null> {
  // When opened as a real extension popup, currentWindow refers to the
  // browser window the user was in (not the popup's own floating window),
  // so this returns the tab they were viewing. activeTab grants access to
  // title + url for that one tab on user-gesture popup open; no broader
  // tabs permission is required.
  const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
  if (tab != null && tab.url != null && !tab.url.startsWith("chrome-extension://")) {
    return tab;
  }
  return null;
}

async function render(): Promise<void> {
  let settings;
  try {
    settings = await loadSettings();
  } catch (err) {
    if (err instanceof SettingsCorruptError) {
      root!.innerHTML = `<p class="err">Settings are corrupted — please reconfigure gitmarks.</p>
        <button id="setup">Open settings</button>`;
      document.getElementById("setup")?.addEventListener("click", () => {
        browser.runtime.openOptionsPage();
        window.close();
      });
      return;
    }
    throw err;
  }
  if (settings == null) {
    root!.innerHTML = `
      <p class="title">Welcome to gitmarks.</p>
      <button id="setup">Set up gitmarks</button>
    `;
    document.getElementById("setup")!.addEventListener("click", () => {
      browser.runtime.openOptionsPage();
      window.close();
    });
    return;
  }

  const tab = await getActiveTab();
  if (tab == null || tab.url == null) {
    root!.innerHTML = `<p id="status" class="err">No active tab.</p>`;
    return;
  }

  // Static template only — the tab title is set via textContent below so no
  // dynamic value ever reaches innerHTML (AMO flags any interpolated
  // innerHTML, issue #75).
  root!.innerHTML = `
    <p class="title"></p>
    <div id="tags"></div>
    <button id="save">Save this page</button>
    <button id="save-all" class="secondary">Save all tabs</button>
    <p id="status"></p>
  `;
  const titleEl = root!.querySelector<HTMLParagraphElement>(".title")!;
  titleEl.textContent = tab.title ?? tab.url;
  titleEl.title = tab.title ?? tab.url;

  const stored = await browser.storage.local.get(["gitmarks:lastError", TAB_ACCESS_NOTE_SEEN_KEY]);
  const lastErr = stored["gitmarks:lastError"] as LastErrorRecord | undefined;
  // Safari only, once per install: explain its website-access prompt before
  // the first "Save all tabs" triggers it.
  const tabAccessPrimer = createTabAccessPrimer(
    isSafariExtensionUrl(browser.runtime.getURL("")) && stored[TAB_ACCESS_NOTE_SEEN_KEY] !== true,
    () => browser.storage.local.set({ [TAB_ACCESS_NOTE_SEEN_KEY]: true }),
  );
  if (lastErr != null) {
    const banner = document.createElement("p");
    banner.className = "err";
    banner.style.fontSize = "0.8rem";
    banner.style.marginTop = "0.5rem";
    const label = lastErr.kind === "auth" ? "Background sync auth failed" : `Background ${lastErr.source} failed`;
    banner.textContent = `${label}: ${lastErr.message}`;
    root!.appendChild(banner);
  }

  const saveBtn = document.getElementById("save") as HTMLButtonElement;
  const saveAllBtn = document.getElementById("save-all") as HTMLButtonElement;
  const status = document.getElementById("status")!;

  const makeClient = () =>
    new GitHubClient({
      owner: settings.owner,
      repo: settings.repo,
      token: settings.token,
      branch: settings.branch,
    });

  // ── Tags ──────────────────────────────────────────────────────────────
  // Remote data powers suggestions, chip colors, and "already saved"
  // detection. It loads in the background; the box is usable immediately.
  let bookmarks: Bookmark[] = [];
  let tagsFile: TagsFile | null = null;
  let known: string[] = [];
  // Set when this URL is already bookmarked: the chips were prefilled with its
  // tags, so saving sends the full desired set (replaceTags) and may remove.
  let existing: Bookmark | null = null;
  const sameTags = (a: readonly string[], b: readonly string[]) =>
    a.length === b.length && a.every((t, i) => t === b[i]);

  const tagInput = new TagInput({
    container: document.getElementById("tags")!,
    canonicalize: (t) => canonicalTag(t, known),
    colorFor: (t) => tagsFile?.tags[t]?.color,
    getSuggestions: (selected, query) =>
      suggestTags({
        bookmarks,
        known,
        url: tab.url!,
        title: tab.title ?? "",
        selected,
        query,
      }),
    onSubmit: () => saveBtn.click(),
  });
  tagInput.input.focus();

  void (async () => {
    try {
      const client = makeClient();
      const [bmRes, tagRes] = await Promise.allSettled([
        client.read<unknown>(BOOKMARKS_PATH),
        client.read<unknown>("tags.json"),
      ]);
      // Re-validate remote data before using any of it (same rule as the web UI).
      if (bmRes.status === "fulfilled") {
        const parsed = bookmarksFileSchema.safeParse(bmRes.value.data);
        if (parsed.success) bookmarks = parsed.data.bookmarks;
      }
      if (tagRes.status === "fulfilled") {
        const parsed = tagsFileSchema.safeParse(tagRes.value.data);
        if (parsed.success) tagsFile = parsed.data;
      }
      known = knownTags(bookmarks, tagsFile);

      const url = normalizeUrl(tab.url!, {
        stripTrackingParams: settings.stripTrackingParams ?? false,
      });
      const match = bookmarks.find((b) => b.deleted_at == null && b.url === url);
      if (match != null && !saveBtn.disabled) {
        existing = match;
        // Keep anything typed before the data arrived.
        tagInput.setTags([...match.tags, ...tagInput.tags]);
        saveBtn.textContent = "Update tags";
        status.className = "ok";
        status.textContent = "Already saved";
      } else {
        tagInput.refresh();
      }
    } catch (err) {
      // Suggestions are best-effort; saving still works without them.
      console.warn("[gitmarks] tag data load failed", err);
    }
  })();

  saveBtn.addEventListener("click", async () => {
    tagInput.commitPending();
    const tags = [...tagInput.tags];
    if (existing != null && sameTags(tags, existing.tags)) {
      // Nothing changed — don't make an empty commit.
      window.close();
      return;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = "saving…";
    status.className = "";
    status.textContent = "";
    let result: SaveResult;
    try {
      const source = await getWriteSource();
      result = await saveBookmark(
        makeClient(),
        { url: tab.url!, title: tab.title ?? tab.url! },
        source,
        new Date().toISOString(),
        {
          stripTrackingParams: settings.stripTrackingParams,
          tags,
          replaceTags: existing != null,
        },
      );
    } catch (err) {
      result = {
        ok: false,
        kind: "unknown",
        message: err instanceof Error ? err.message : String(err),
      };
    }
    applySaveResult(saveBtn, status, result);
  });

  saveAllBtn.addEventListener("click", async () => {
    // Reading every tab's url/title needs the "tabs" permission, which is
    // *optional* (kept out of the install prompt). requestTabsPermission()
    // must stay the FIRST statement here — Firefox voids the user-input
    // gesture across `await`s and rejects permissions.request() outside a
    // gesture (issue #68). Requesting from a popup can close the popup when
    // the prompt appears; if so the grant still sticks, and the next click
    // sees it already granted (request resolves true, no prompt) and proceeds.
    // The primer check before it is synchronous, so the gesture is intact; when
    // it shows its explanation this click ends here and the next one requests.
    if (tabAccessPrimer.intercept(saveAllBtn, status)) return;
    const perm = await requestTabsPermission();
    if (!perm.granted) {
      status.className = "err";
      status.textContent =
        perm.error != null
          ? `Tab access failed: ${perm.error}`
          : "Allow tab access to save all tabs.";
      return;
    }
    tagInput.commitPending();
    saveAllBtn.disabled = true;
    saveAllBtn.textContent = "saving all…";
    status.className = "";
    status.textContent = "";
    let result: SaveAllTabsResult;
    // Tabs that came back with no address, so they could not be considered;
    // the result line mentions them instead of just "no tabs to save".
    let unreadableTabs = 0;
    try {
      const source = await getWriteSource();
      // currentWindow only — cross-window is out of scope.
      const tabs = await browser.tabs.query({ currentWindow: true });
      unreadableTabs = countTabsWithoutAddress(tabs);
      // Only real web pages. isSafeBookmarkUrl (the XSS guard) also allows
      // chrome:/about:/extension schemes, but those aren't useful bookmarks —
      // so restrict the batch to http(s) here. saveAllTabs still applies the
      // safety guard as defense in depth.
      const pages = tabs
        .filter(
          (t): t is browser.Tabs.Tab & { url: string } =>
            t.url != null && /^https?:\/\//i.test(t.url),
        )
        .map((t) => ({ url: t.url, title: t.title ?? t.url }));
      const nowIso = new Date().toISOString();
      result = await saveAllTabs(makeClient(), pages, source, nowIso, {
        stripTrackingParams: settings.stripTrackingParams,
        folder: `Session ${nowIso.slice(0, 10)}`,
        tags: [...tagInput.tags],
      });
    } catch (err) {
      result = {
        ok: false,
        kind: "unknown",
        message: err instanceof Error ? err.message : String(err),
      };
    }
    applySaveAllResult(saveAllBtn, status, result, { unreadableTabs });
  });
}

render().catch((err) => {
  console.error("[gitmarks] popup render failed", err);
  if (root != null) {
    root.innerHTML = `<p class="err">Something went wrong opening gitmarks. Please reload the extension.</p>`;
  }
});
