# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project status

Six packages are merged to main and working:
- `@gitmarks/core` (`packages/core/`) — schemas, GitHub Contents API client with optimistic concurrency, ULID/URL helpers (incl. opt-in tracking-param stripping), pure mutation helpers (incl. batched `addBookmarks`), tag helpers (`normalizeTag`/`canonicalTag`/`mergeTags`), example fixtures. 100 unit tests.
- `@gitmarks/extension-shared` (`packages/extension-shared/`) — canonical owner of the cross-browser extension code: popup, options, background, all of `src/lib/`, and the chrome/browser stub. 257 unit tests live here. Consumed by the browser shells via `workspace:*` (Chrome/Firefox use background+popup+options; Safari popup+options only). Uses `browser.*` via `webextension-polyfill`.
- `@gitmarks/extension-chrome` (`packages/extension-chrome/`) — Chrome MV3 shell. Manifest + Vite/crxjs build + Playwright e2e (4 passing, 2 skipped — see issue history for the activeTab/Playwright limitation). Source files are thin entries that re-export from `extension-shared` via its `exports` map.
- `@gitmarks/extension-firefox` (`packages/extension-firefox/`) — Firefox MV3 shell. Manifest + plain Vite build + manual smoke test (Playwright Firefox doesn't reliably drive WebExtensions). Targets Firefox 121+. **Firefox does NOT support `background.service_worker`** — its manifest uses an event-page background (`background.scripts` + `type: module`) running the same `background.ts` bundle; Chrome's manifest uses `service_worker` (issue #64). Load via `about:debugging` → "Load Temporary Add-on".
- `@gitmarks/extension-safari` (`packages/extension-safari/`) — Safari shell, **save-only client**: Safari does NOT implement `browser.bookmarks`, so this shell ships no background at all (no listeners/reconcile/apply-remote/poll — all of that exists to sync the native tree) and no `bookmarks`/`alarms` permissions. Popup save (with tags), save-all-tabs, and options work unchanged; management happens in the web UI, bundled at `web/index.html` like the other shells. Plain Vite build (popup + options entries only, plus the `copy-web.mjs` step) produces a converter-ready `dist/`; the Xcode conversion (`xcrun safari-web-extension-converter`), signing, and manual smoke test are macOS-only — steps in its README. Converted and smoke-tested on 2026-12-08 (Safari 26.6.2, macOS 26.6.2, Xcode 27.0). Safari grants tab addresses per website, so the first **Save all tabs** triggers Safari's own website-access prompt (and, after a permanent grant, a "can see your browsing history on all websites" line in Safari Settings) — the popup explains this once beforehand (`tab-access-note.ts`). Generated `xcode/` dir is git-ignored.
- `@gitmarks/web` (`packages/web/`) — Vite + React + Tailwind SPA. List, search, tag management, bulk operations, trash, Netscape HTML export. Talks directly to GitHub via `@gitmarks/core`. Hash routing (`#/setup`, `#/`, `#/tags`, `#/trash`). Also bundled into each extension at `web/index.html` (see "Bundled web UI" below). 162 unit + component tests.

Total: 519 unit + component tests across the monorepo, plus 12 Playwright e2e (10 passing, 2 skipped) in the Chrome shell. The web UI is auto-deployed to GitHub Pages by `.github/workflows/deploy-web.yml` on every push to `main` that touches `packages/web/**` or `packages/core/**`.

Pending packages: none — all roadmap packages exist. Safari's macOS-side conversion + smoke test are done; it runs unsigned for personal use (signing/distribution is out of scope, see its README).

`spec.md` remains the source of truth for design decisions that aren't visible in the code.

## What this is

`gitmarks` is a serverless cross-browser bookmark sync system. Architecture: browser extensions and a web UI both talk directly to the GitHub Contents API, reading and writing a `bookmarks.json` / `tags.json` pair in the user's own private repo. No server, no backend.

## Load-bearing invariants

These are spec-level constraints; don't violate without an explicit discussion:

- **No server, ever.** Clients talk to GitHub REST API directly. PAT lives client-side (`chrome.storage.local`, `localStorage`). The web UI bundled in the extension reads the extension's `storage.local` settings directly — it never keeps its own copy.
- **The user's private GitHub repo is the single source of truth.** Git history is the audit log. No client-side encryption (would defeat human-readable history).
- **Optimistic concurrency** via GitHub file SHA. 409/422 → refetch → replay mutation → retry (up to 3, exponential backoff). Soft deletes (tombstones, GC'd after 30 days) eliminate most conflicts.
- **Sync model:** event-driven push for local changes (500ms debounce, batched), 5-minute poll for remote (`chrome.alarms` + `If-None-Match` so 304s don't burn rate limit).
- **IDs are ULIDs generated client-side.** Native browser node IDs are not stable across reinstalls — the extension maintains a `{ulid: chrome_node_id}` map in `chrome.storage.local`, rebuilt by URL match.
- **Folder ↔ string path:** `Bookmarks Bar` ↔ `""` (root), `Other Bookmarks` ↔ `"_other"`, nested folders joined with `/`. Folder structure is derived from bookmarks, not stored separately.
- **Loop suppression:** when applying a remote change to `chrome.bookmarks`, register the URL in an in-memory TTL map for ~2s so our own listener doesn't echo it back to GitHub.
- **URL safety:** Bookmark URLs are checked against an allowlist of safe schemes (`isSafeBookmarkUrl` in `@gitmarks/core`) at every write or render boundary: (a) popup save in `buildBookmark` (throws); (b) the SW listener path in `applyBatch` create + update branches (skip + warn); (c) reconcile's `remoteByUrl` construction (filters unsafe remote entries before they reach the local tree or the idMap); (d) reconcile's `localOnly` upload loop (filters unsafe local entries before pushing to GitHub); (e) the `apply-remote` boundary that writes remote entries into `browser.bookmarks` (skip + warn); (f) the web UI's `BookmarkRow` render (turns unsafe URLs into non-clickable italic spans with a tooltip). Unsafe schemes (`javascript:`, `data:`, etc.) are rejected/skipped everywhere bookmarks cross a trust boundary.
- **Remote file validation:** `useGitmarksData` re-validates `bookmarks.json` and `tags.json` through Zod (`bookmarksFileSchema` / `tagsFileSchema`) after reading from GitHub. Malformed remote data surfaces as an error rather than rendering attacker-controlled fields.
- **Tag color guard:** `TagChip` regex-validates the color string before placing it into a CSS `style` object; malformed colors fall back to a default.
- **CSP:** Both extension manifests carry an explicit `content_security_policy.extension_pages` restricting `connect-src` to `'self' https://api.github.com`, disallowing inline scripts. That policy also covers the bundled web UI (`web/index.html` is an extension page). The web UI's `<meta>` CSP is injected by a Vite plugin scoped to `apply: "build"` only (running it in dev would block Vite's HMR WebSocket); `frame-ancestors` is intentionally omitted because `<meta>` cannot enforce it per CSP3 — clickjacking defense must come from an HTTP header at the hosting layer.

## Architecture by package

### `@gitmarks/core` (`packages/core/`)

Pure TypeScript ESM library. No browser APIs, no React. Three layers:

- **Schemas** (`src/schema/`): Zod schemas for `bookmarks.json` and `tags.json`. Inferred types (`Bookmark`, `BookmarksFile`, `Tag`, `TagsFile`).
- **Primitives** (`src/url.ts`, `src/ulid.ts`): URL normalization (strip trailing slash, drop non-hashbang fragments, optionally strip utm_*/fbclid/gclid/msclkid/mc_* tracking params via `{ stripTrackingParams: true }`) and ULID generation. Wrappers so call sites depend on `@gitmarks/core` not `ulid` directly.
- **Mutations** (`src/mutate.ts`): pure functions — `addBookmark`, `updateBookmark`, `softDeleteBookmark`, `gcTombstones`. Each takes a `BookmarksFile` and `nowIso`, returns a new file. **Purity is load-bearing** — `GitHubClient.update()` replays these on conflict, so they must not close over external state.
- **GitHub client** (`src/github/client.ts`): `GitHubClient` class with `read`, `readIfChanged` (ETag-conditional), `write` (create or update) — both reads are `cache: "no-store"`, because GitHub lets a browser cache contents responses for 60s and `update()` must never act on a stale copy — `update` (read → mutate → write with 409/422 replay; the commit message may be a function of the value being written and the one it replaces, re-evaluated on each replay, for messages that report what the mutation actually did; a `mutate` that returns its input itself (`===`) means "no change" and skips the write, so no empty commit). DI fetch in the constructor for testability — no `msw` needed.

The public API is curated via `src/index.ts` (25 exports). Anything not exported is internal — never deep-import from this package.

### `@gitmarks/extension-shared` (`packages/extension-shared/`)

Cross-browser source — owns all popup, options, background, and `src/lib/` modules. Both browser shells import from here via the `exports` map (`./background`, `./popup`, `./options`). Uses `browser.*` via `webextension-polyfill`. No framework — vanilla HTML+TS.

- **Service worker** (`src/background.ts`): registers `browser.bookmarks.*` listeners, creates the periodic poll alarm, and triggers reconciliation from several top-level-registered events so it actually runs when needed: `storage.onChanged` on the settings key (setup completed / repo switched — clears the staleness stamp and reconciles immediately so existing bookmarks import without a restart), `runtime.onInstalled`, `runtime.onStartup`, and top-level eval. `runMaybeReconcile`'s 1-hour staleness guard still applies to the eval/startup paths. (Earlier versions only reconciled on cold-start eval, so existing bookmarks never imported after setup — see issue #54.)
- **Pure libs** (`src/lib/`):
  - `settings.ts` — Zod-validated `browser.storage.local` wrapper
  - `machine-id.ts` — 8-char Crockford base32 ID, persisted; `getWriteSource()` combines it with the browser label (the one place that reads `runtime.getURL` and `navigator.userAgentData.brands`)
  - `write-source.ts` — pure: `browserLabel(extensionUrl, uaBrands)` (`moz-extension://` → `firefox`, `safari-web-extension://` → `safari`; otherwise Chromium, told apart by UA-CH brand: `Brave` → `brave`, `Microsoft Edge` → `edge`, else `chrome`) and the branded `WriteSource` string `<browser>@<machineId>`
  - `bookmark-factory.ts` — `{url, title, source, nowIso, stripTrackingParams?}` → `Bookmark` (`added_from` = `source`)
  - `save-flow.ts` — orchestration; on first-save 404, bootstraps with empty file then retries
  - `folder-path.ts` — tree node ↔ `"Research/AI"` path conversion
  - `bookmark-roots.ts` — `findRootIds`: picks the two synced root folders (bar, other) from the tree root's children. A node that reports a `folderType` (Chromium 134+: Chrome, Edge, Brave) is classified by it alone (`bookmarks-bar` / `other`); a node without one falls back to known ids (Firefox `toolbar_____` / `unfiled_____`, older Chromium `1` / `2`). **Root ids are not fixed** — a real Edge profile had "Other favorites" at `375`, which broke every native-tree path while the lookup was id-only. When several folders share a type (account and local copies) the legacy id wins, else the first in tree order
  - `id-mapping.ts` — bidirectional `{ulid: chromeNodeId}` map
  - `suppression.ts` — in-memory URL + nodeId TTL maps (2s) to prevent loop-back
  - `apply-remote.ts` — push a `BookmarksFile` state into `browser.bookmarks`; filters unsafe URL schemes (`javascript:`, `data:`, etc.) via `isSafeBookmarkUrl` from core
  - `reconcile.ts` — merge local tree and remote file by URL on cold start; after uploading, each local-only node is mapped to the entry it actually became (its own new one, or the one already in the file if another device added that URL first), never to an id that was not written
  - `listeners.ts` — `browser.bookmarks.*` listeners with 500ms global debounce, batched flush. A native create for a URL that already has an active entry (saved from the popup or by another device, not yet mirrored by the poll) binds the node to that entry instead of adding a duplicate, unless the entry already belongs to another local bookmark. A failed batch stays queued and is retried, so the mutator must never throw on data it can meet in the remote file — e.g. a delete whose entry is already gone (or already tombstoned) is skipped, not an error. Clearing a processed batch always uses `pending.slice(batch.length)`, never `pending = []`, because events arrive during the flush's awaits
  - `background-core.ts` — dependency-injected `runMaybeReconcile` and `runPollRemoteOnce` (testable orchestration extracted from the SW entry)
  - `tag-suggest.ts` — `knownTags` (tags.json keys ∪ tags used on active bookmarks) and `suggestTags` (local ranking: same-host tags, title-word matches, popularity; prefix-filtered by typed text)
  - `tag-input.ts` — popup chip input (`TagInput`): Enter/comma commits, Enter on empty submits (= save), Backspace removes last; DOM via `createElement`/`textContent` only; chip colors from `tags.json` only if they pass the `#RRGGBB` guard
  - `bookmarks-file.ts` — `BOOKMARKS_PATH` + `updateBookmarksOrBootstrap` shared by save-flow, listeners, reconcile; every write also runs `gcTombstones(…, TOMBSTONE_TTL_DAYS = 30)` so tombstone GC rides along with normal writes; a mutator that returns its input unchanged is passed through as-is (no GC, no write)
  - `network-error.ts` — `isNetworkFailureMessage` + the shared "Network error" text; recognises each engine's fetch-failure wording (Chrome "Failed to fetch", Firefox "NetworkError…", Safari "Load failed") for save-flow and options
  - `tab-access-note.ts` — Safari-only, once per install: the first "Save all tabs" click shows an explanation of Safari's website-access prompt (what is read, when, where it goes, how to revoke) and the next click proceeds; `intercept` is synchronous so the permission request keeps its user gesture
  - `tab-addresses.ts` — `countTabsWithoutAddress`: tabs that came back with no address (a browser can withhold it), not counting a Chromium tab that is still navigating; the popup reports the number as a fact, without claiming why
  - `web-ui-link.ts` — points the popup's "Open web UI" footer link at the bundled `web/index.html` (opened via `tabs.create`; the public-site href in `popup.html` is only a fallback)

**Popup save vs. SW save** (architectural decision worth noting): the popup constructs its own `GitHubClient` and calls `saveBookmark` directly in the page context. The service worker handles `browser.bookmarks.*` events and the poll alarm. The two paths don't talk via `browser.runtime.sendMessage`. This split is intentional — it makes the popup save reliable (clear page lifecycle) and keeps the SW focused on event-driven work.

**Write attribution** (`added_from` + commit messages): every write names its source as `<browser>@<machineId>` — `chrome@…`, `firefox@…`, `safari@…`, `brave@…` or `edge@…` (other Chromium derivatives say `chrome`). Only signals that read the same in the popup and the background worker are used, so one install always gets one label. The popup and the background entry call `getWriteSource()` and pass the result down; `saveBookmark`, `saveAllTabs`, `reconcile`, the listener deps (`getSource`) and `updateBookmarksOrBootstrap` all take it as an argument and never read browser globals themselves. `added_from` is set when an entry is created and never rewritten, so entries saved before this change keep `chrome@…` even if Firefox wrote them (all browsers were labelled `chrome` until then); the core schema accepts any `<browser>@<machine>`. `saveBookmark`, `saveAllTabs` and the listener flush pass their commit message as a function, because what they did (add vs. tag update, how many were added, how many entries a sync batch really changed) is only known once the mutator has run against the current file. When that turns out to be nothing — every tab already saved, a batch of no-op events, a reconcile another device beat us to — the mutator returns the file untouched and no commit is made.

**Popup tags** (tag-before-save): the popup reads `bookmarks.json` + `tags.json` on open (Zod-revalidated, best-effort — save works without them) for suggestions, chip colors, and already-saved detection. `saveBookmark` dedupes by normalized URL **inside the mutator** (so a 409 replay sees concurrent edits): an existing active bookmark gets its tags updated (`replaceTags: true` when the popup prefilled them, so removals stick; otherwise a union, so a save made before data loaded can't drop tags) and nothing else changes; otherwise it's added. If the entry already has exactly those tags the save is a no-op: outcome `unchanged`, no commit, popup says "already saved". The popup never writes `tags.json` — new tags exist only on bookmarks until the web UI's tag manager registers/colors them (one write, one commit per save). Tag names keep case; typed tags are canonicalized case-insensitively to an existing spelling. Native-tree edits patch url/title only, so gitmarks-only fields (`tags`, `notes`) survive them (regression test in `listeners.test.ts`).

### `@gitmarks/extension-chrome`, `@gitmarks/extension-firefox`, `@gitmarks/extension-safari` (shells)

Each is a thin browser-specific shell over `@gitmarks/extension-shared`:
- Own manifest (Chrome: TS via `@crxjs/vite-plugin defineManifest`; Firefox/Safari: literal `manifest.json` copied into `dist/` post-build by `scripts/copy-manifest.mjs`)
- Own Vite config (Chrome: `crx({manifest})` plugin; Firefox/Safari: plain multi-entry with `root: "src"` + `outDir: "../dist"`)
- A post-build `scripts/copy-web.mjs dist` step that copies `packages/web/dist` (index.html + assets, no sourcemaps) into `dist/web/`; each shell devDepends on `@gitmarks/web` so `pnpm -r build` builds the web UI first
- Own entry files that side-effect-import from `@gitmarks/extension-shared/{background,popup,options}` — except Safari, which has no background entry at all (Safari lacks `browser.bookmarks`, so the whole sync layer is omitted; save-only client)
- HTML files are copied from `extension-shared/src/` at build time by each shell's `scripts/copy-html.mjs` (git-ignored in the shells)
- Chrome owns the Playwright e2e suite; Firefox and Safari rely on the manual smoke tests in their READMEs (Safari's additionally requires the macOS `safari-web-extension-converter`/Xcode step)

### `@gitmarks/web` (`packages/web/`)

Vite + React 18 + Tailwind 3 SPA. Read-side: list, search, tag management. Hash routing (`createHashRouter`) so it deploys at any path on GitHub Pages or Cloudflare Pages. Cyan/magenta on dark per `spec.md`.

- **Settings** (`src/lib/settings.ts`): Zod-validated `localStorage` wrapper for `{token, owner, repo, branch}`. Same PAT model as the extensions.
- **Client wrapper** (`src/lib/client.ts`): `makeClient(settings, fetch?)` builds a `GitHubClient`; `validateConnection` returns a discriminated `ValidateResult` (`ok-with-files` | `ok-no-files` | `auth-failed` | `repo-not-found` | `network-error`).
- **Data hook** (`src/hooks/useGitmarksData.ts`): loads `bookmarks.json` + `tags.json` on mount; tracks ETags and uses `readIfChanged` on `refresh()`. Seeds empty files on 404 so freshly-set-up users see the empty state, not an error. `writeTags(mutator, message)` delegates to `client.update("tags.json", …)` for 409 retry-replay, creating `tags.json` first when the repo has none. Every remote file is schema-validated before use on all four paths: initial load, refresh, the file a write's mutator runs on, and the write's result. Validation is a gate, not a filter: a write's mutator runs on the original remote object, never on the parsed copy, because parsing drops fields the schema doesn't know and writing that back would erase them for every device. The parsed copy is for rendering only.
- **Pure helpers** (`src/lib/data.ts`, `src/lib/tag-mutations.ts`): `visibleBookmarks` (filters tombstones), `deletedBookmarks` (returns soft-deleted within GC window), `searchBookmarks` (case-insensitive substring across title/url/tags/notes), `allUsedTags`, plus `addTag`/`renameTag`/`setTagColor`/`deleteTag`. All pure so they can be replayed inside `client.update`.
- **Routes** (`src/routes/`): `SetupPage` (PAT entry + Validate + Save), `ListPage` (search + tag-filter sidebar + BookmarkList), `TagsPage` (TagManager wired to `writeTags`), `TrashPage` (deleted bookmarks with restore).
- **Layout** (`src/components/Layout.tsx`): header, nav, status pill (loading/ok/warn/err), Sync-from-GitHub button, Export button.
- **Bulk operations** (`src/lib/bulk-mutations.ts`, `src/components/BulkActionsBar.tsx`, `src/hooks/useSelection.ts`): multi-select state; bulk add tag / remove tag / set folder / soft-delete; each fires one `client.update` call per action. A bulk mutator patches only the selected entries it actually changes (ids no longer in the file are skipped, not an error) and returns the file itself when that is none, so a no-op action makes no commit. Count-bearing commit messages (`moveToTrashMessage`, `emptyTrashMessage`, `dedupeMessage`) are functions of the write, not of the page's possibly stale copy.
- **Trash** (`src/routes/TrashPage.tsx`, `src/components/TrashList.tsx`): filters `deleted_at != null` within the 30-day GC window; restore clears `deleted_at` via `bulkRestore`.
- **Duplicate cleanup** (`src/lib/dedupe.ts`, `src/components/DuplicatesNotice.tsx`): when several active entries share a normalized URL, the list page shows a notice; confirming keeps the first entry per URL (file order — the one reconcile maps), merges tags/notes into it, and soft-deletes the rest in one `client.update`. Tombstones (not hard deletes) so each device's next poll removes its local copies. Exists to clean up the pre-#84 reconcile duplication. The Trash page's **Empty trash** (`emptyTrash` drops every entry with `deleted_at` set, whatever its timestamp) then hard-removes tombstones so the file shrinks. (The extension also drops tombstones past 30 days on every write — see `bookmarks-file.ts`.)
- **Export** (`src/lib/netscape-export.ts`, `src/lib/download.ts`): generates Netscape Bookmark File Format and triggers a browser download via Blob.

**Bundled web UI (no second setup):** the public site (paperhurts.github.io) is a different origin from the extension, so its `localStorage` can't see the PAT the user entered in the extension, and users had to set up twice. Each extension therefore ships the same web build (`base: "./"` + hash routing make it location-independent) at `web/index.html`, and the popup opens that copy. At runtime `isExtensionPage()` (extension protocol + a `storage.local` API) switches `RequireSettings` to `loadExtensionSettings()`, which reads and Zod-validates the extension's `gitmarks:settings` asynchronously. In that mode the PAT form is never shown: `/setup` and the no-settings state render `ExtensionSetupNotice` → `runtime.openOptionsPage()`, and Sign out is hidden (it would clear the extension's own settings). The public site's localStorage path is unchanged.

**Tag rename is decoupled from bookmark refs by design** — `renameTag` only mutates `tags.json`. Bookmark `tags[]` entries still reference the old name until updated by the extension's save path. Per `spec.md` §"`tags.json`": "Separate file so renaming a tag doesn't churn every bookmark."

**Test compromise worth knowing:** routing tests use `MemoryRouter + Routes/Route` rather than the production `createHashRouter` to sidestep a Node 24 / undici / jsdom AbortSignal incompatibility (`createHashRouter` triggers `new Request()` whose AbortSignal jsdom doesn't recognize). `RequireSettings` is exported from `App.tsx` for this purpose; the test setup file has a narrow `unhandledRejection` filter for the same root cause. Production wiring uses the real hash router and is verified by the manual smoke test in `packages/web/README.md`.

## Testing

- **Unit tests** (`packages/*/test/*.test.ts`): Vitest. The extension package uses jsdom + a `chrome.*` stub at `test/setup.ts` for tests that touch the chrome API. Pure logic is unit-tested in isolation.
- **Browser e2e** (`packages/extension-chrome/e2e/*.spec.ts`): Playwright with persistent context, loads the built `dist/` as an unpacked extension into a real Chromium. GitHub API is mocked via `page.route()`. Verifies popup + options + native chrome.bookmarks API integration.
- **Manual smoke test:** `packages/extension-chrome/README.md` has the checklist for verifying the full production wiring in a real browser session.

**Known Playwright gap (not fully understood):** during development we couldn't reliably get `chrome.bookmarks.*` events dispatched from `serviceWorker.evaluate()` to reach listeners registered by `background.ts` within the test timeout. The likely culprits are SW eviction between setup and event dispatch, and the 500ms debounce + GitHub round-trip exceeding Playwright's default `actionTimeout`. The root cause wasn't fully isolated. The e2e tests work around it by inlining the equivalent algorithm into the evaluate context (where the mocked `fetch` is available); the listener-debounce-flush dispatch path is unit-tested separately, and the production wiring is verified by the manual smoke test in `packages/extension-chrome/README.md`. A future investigation could revisit this — `globalThis.fetch` IS shared between the evaluate context and the module, which strongly suggests the V8 contexts aren't truly isolated.

## Build commands

```bash
# All packages
pnpm install
pnpm test
pnpm typecheck
pnpm build

# Single package
pnpm --filter @gitmarks/core test
pnpm --filter @gitmarks/extension-chrome e2e
```

## Roadmap (in dependency order)

1. ✅ `@gitmarks/core`
2. ✅ Chrome MVP (toolbar save)
3. ✅ Chrome native tree integration
4. ✅ Firefox MV3 add-on (`webextension-polyfill` + extension-shared) — issue [#23](https://github.com/paperhurts/gitmarks/issues/23)
5. ✅ Web UI v1: list / search / tag management — issue [#24](https://github.com/paperhurts/gitmarks/issues/24)
6. ✅ Web UI v2: bulk operations + trash + export — issue [#25](https://github.com/paperhurts/gitmarks/issues/25)
7. ✅ Safari (`safari-web-extension-converter`) — issue [#26](https://github.com/paperhurts/gitmarks/issues/26) — save-only client (no `browser.bookmarks` in Safari); converted with Xcode and smoke-tested on macOS (Safari 26.6)
8. ✅ Bookmark all open tabs in one action — "Save all tabs" popup button, batched single `bookmarks.json` write via `addBookmarks` (dedupe by URL vs active + within batch), groups into a dated `Session YYYY-MM-DD` folder, http(s)-only + `isSafeBookmarkUrl` guard, `tabs` permission — issue [#46](https://github.com/paperhurts/gitmarks/issues/46)
9. ✅ Popup polish: auto-dismiss ~1.2s after a successful save (`setTimeout(window.close)`); restyle popup to the web UI palette (ink/cyan/magenta, mono font, magenta wordmark)
10. ✅ Popup tags (tag before saving): chip input with local suggestions (domain memory, title words, popularity), `tags.json` colors, already-saved pages prefill + "Update tags" (no duplicate bookmark), tags also apply to "Save all tabs"

For next-piece-of-work: every roadmap item is done. Safari's convert/run/smoke-test steps live in `packages/extension-safari/README.md` — rerun that smoke test after changes to the popup, options, or bundled web UI. The plan-driven workflow (`docs/superpowers/plans/YYYY-MM-DD-<feature>.md`) is the expected approach for anything larger than ~3 commits.

## Non-goals (do not implement)

Multi-user/shared collections, history import, thumbnails/rich previews, sub-second sync, public sharing, browser-extension-store distribution, client-side encryption, dedupe beyond exact URL match. Web UI does NOT create bookmarks (that's the extension's job on the actual page). See `spec.md` §"Non-goals" and §"What I'm explicitly NOT building".
