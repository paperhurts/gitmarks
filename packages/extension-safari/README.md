# @gitmarks/extension-safari

Safari web extension. Save bookmarks to your own GitHub repo from the
toolbar popup. Loads the same popup/options code as the Chrome and
Firefox extensions via `@gitmarks/extension-shared`.

## ⚠️ Safari is a save-only client

Safari does **not** implement the `browser.bookmarks` WebExtension API
(long-standing gap — Apple developer forums threads
[650614](https://developer.apple.com/forums/thread/650614),
[658034](https://developer.apple.com/forums/thread/658034),
[721635](https://developer.apple.com/forums/thread/721635); see also the
[MDN compat table](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/bookmarks)).

Everything the background layer does in the other shells — bookmark
listeners, cold-start reconcile, applying remote changes to the native
tree, the 5-minute poll alarm — exists to sync the native bookmark tree,
so none of it can work in Safari. This shell therefore ships **no
background at all** and no `bookmarks`/`alarms` permissions. What works:

- **Save this page** — popup-direct save to GitHub (same code path as
  Chrome/Firefox; the popup never depended on the background), with
  **tags**: type them in the popup before saving, or reopen the popup on a
  saved page to edit its tags.
- **Save all tabs** — batched save into a `Session YYYY-MM-DD` folder
  (`tabs` permission requested on demand; Safari also asks for website
  access — see "Why Safari says gitmarks can see your browsing history"
  below).
- **Options** — PAT/repo/branch setup, validation, strip-tracking-params.
- **Everything else via the web UI** — search, tags, bulk ops, trash,
  export. The popup footer opens a copy bundled in the extension
  (`web/index.html`) that uses the settings you entered in the extension,
  so there is no second setup. The public site
  (https://paperhurts.github.io/gitmarks/) still works with its own setup.

What does NOT work on Safari: bookmarks saved from other browsers do not
appear in Safari's native bookmarks, and bookmarking inside Safari's own
UI (⌘D) does not sync. Save through the gitmarks toolbar popup instead.

If Apple ever ships the bookmarks API, the full background layer can be
turned on by adding the `background` entry + `bookmarks`/`alarms`
permissions back — the shared code already supports it.

## Build (any OS)

```bash
pnpm --filter @gitmarks/extension-safari build
```

Produces a converter-ready web extension in
`packages/extension-safari/dist/` (manifest, popup, options, icons, and the
bundled web UI under `web/`). The build needs `@gitmarks/core` and
`@gitmarks/web` built first — from a fresh clone run `pnpm install` then
`pnpm build` once (builds everything in order).

## Convert + run (macOS only)

Apple's converter and Xcode only run on macOS. On a Mac with Xcode
installed:

```bash
xcrun safari-web-extension-converter packages/extension-safari/dist \
  --project-location packages/extension-safari/xcode \
  --app-name gitmarks \
  --bundle-identifier dev.paperhurts.gitmarks \
  --macos-only \
  --no-open --no-prompt
```

The converter ships with full Xcode, not the Command Line Tools. If it
fails with `unable to find utility "safari-web-extension-converter"`
(or `xcodebuild` says it "requires Xcode"), the active developer
directory is the Command Line Tools — either switch it once with
`sudo xcode-select -s /Applications/Xcode.app`, or prefix each command
with `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer`.

Expect one warning: `open_in_tab` is "not supported by your current
version of Safari". It's harmless — Safari opens the options page in a
tab regardless.

The generated Xcode project lands in `packages/extension-safari/xcode/`
(git-ignored — it's derived output). It references the files in `dist/`
in place rather than copying them, so after a `dist/` rebuild you only
need to rebuild the app; re-run the converter (add `--force`) only when
the set of top-level files in `dist/` changes.

Then:

1. Open the project: `open packages/extension-safari/xcode/gitmarks/gitmarks.xcodeproj`
2. Build & run the macOS app target (⌘R). The wrapper app registers the
   extension with Safari; the app window itself can be closed.
   Without the Xcode UI:

   ```bash
   cd packages/extension-safari/xcode/gitmarks
   xcodebuild -project gitmarks.xcodeproj -scheme gitmarks -configuration Debug \
     -derivedDataPath ../build CODE_SIGN_IDENTITY=- build
   open ../build/Build/Products/Debug/gitmarks.app
   ```
3. Safari → Settings → **Developer** tab → enable **Allow unsigned
   extensions** (asks for your password). If there is no Developer tab,
   enable **Show features for web developers** under Advanced first.
   On older Safari: Develop menu → Allow Unsigned Extensions.
4. Safari → Settings → **Extensions** → enable **gitmarks**.
5. Allow access if Safari asks. On a fresh install Validate and **Save
   this page** show no prompt; **Save all tabs** does (next section).

**After every Safari relaunch** (unless signed) the setting resets and
gitmarks vanishes from both the toolbar and the Extensions list. To get
it back: re-enable **Allow unsigned extensions**, then launch the wrapper
app again (`open …/gitmarks.app`) — the extension is not re-listed until
the app runs — and re-tick gitmarks under Extensions.

### Why Safari says gitmarks "can see your browsing history"

Safari hands out tab addresses per website, so **Save all tabs** — which
has to read every open tab — makes Safari ask for access to the websites
open in the window. Its prompt names them, says the extension would be
able to see your browsing history on those websites, and offers
**Deny**, **Always Allow** and **Allow for One Day**, plus a **Remember
for other websites** checkbox. **Allow for One Day** is the narrowest
grant on offer. If you allow it permanently for every website, Settings
→ Extensions → gitmarks reads "This extension can see your browsing
history on all websites you visit."

What gitmarks does with that access: it reads tab titles and addresses,
only at the moment you click **Save all tabs**, and writes them only to
your GitHub repo. There is no background script and no content script,
so nothing runs between clicks. Because the Safari wording is alarming
on its own, the popup explains this once, before the first **Save all
tabs** — that click shows the explanation and turns the button into
**OK, save all tabs**; the next click continues to Safari's prompt.

If you would rather not grant it, don't use **Save all tabs** — on a
fresh install, saving one page at a time shows no prompt. To take the
access back afterwards: Safari → Settings → Extensions → gitmarks →
**Edit Websites…** (Safari's Websites settings). Once it is set back to
**Ask**, Safari asks per website the next time you click the gitmarks
icon there — a small prompt on the toolbar icon offering **Allow for One
Day**, **Always Allow on This Website** or **Always Allow on Every
Website…**. The last one brings up a second confirmation, which says the
extension would be able to see all your browsing history and offers
**Always Allow on Every Website** or **Cancel**. That is the widest
grant Safari offers; on a fresh install, saving one page at a time
needed none of these prompts.

### Signing / distribution

- **Personal use, free:** run unsigned as above; re-enable "Allow
  unsigned extensions" after each Safari restart, rebuild from Xcode
  when the local signature expires.
- **Stable personal install:** sign with an Apple Developer account
  ($99/yr) using a Developer ID / development certificate in the Xcode
  target's Signing settings.
- Mac App Store listing and iOS Safari are out of scope (issue #26).

## First-run setup

Identical to Chrome — see `packages/extension-chrome/README.md`
"First-run setup". PAT + owner/repo/branch in the options page, Validate,
Save.

## Uninstall

Delete the wrapper app (and remove the extension in Safari Settings →
Extensions). **This does NOT revoke your GitHub PAT** — delete the token
at github.com → Settings → Developer settings → Personal access tokens.

## Manual smoke test (macOS)

The shared unit suite covers popup/options logic. Safari-specific wiring
needs a manual pass after converting. Last pass: 2026-12-08, Safari
26.6.2 on macOS 26.6.2, Xcode 27.0.

**Load + popup:**

- [ ] Convert, build in Xcode, enable in Safari Settings → Extensions.
      The gitmarks toolbar icon appears.
- [ ] Click the icon before configuring → popup shows "Set up gitmarks".

**Setup flow:**

- [ ] "Set up gitmarks" → options page opens in a tab.
- [ ] Enter PAT + owner + repo + branch → Validate → Save. Both green
      outcomes (file exists / 404-but-repo-found) behave like Chrome.

**Save flow:**

- [ ] On any http(s) page, toolbar icon → **Save this page**. Cyan
      "✓ saved" within ~2s, popup auto-closes ~1.2s later. Entry appears
      in `bookmarks.json` on github.com with `added_from: "safari@<id>"`,
      and the commit message ends with the same `safari@<id>`. (Entries
      saved by builds before December 2026 say `chrome@<id>`.)
- [ ] **Save all tabs:** several http(s) tabs open → **Save all tabs** →
      `✓ saved N tabs`, one batched commit under `Session YYYY-MM-DD`.
      The very first click only shows the tab-access explanation and
      relabels the button **OK, save all tabs**; clicking again makes
      Safari ask for access to the open tabs' websites (**Deny** /
      **Always Allow** / **Allow for One Day**). A page that is already
      saved is skipped and counted, e.g. `✓ saved 3 tabs (skipped 1)`.
      Afterwards Settings → Extensions → gitmarks → **Edit Websites…**
      can revoke the access.
- [ ] **Tags:** on an unsaved page, type a tag + Enter (chip appears), add
      a second with a comma, save. The entry in `bookmarks.json` has both
      tags. Reopen the popup on that page → "Already saved", chips
      prefilled, button reads **Update tags**; remove one → one commit,
      no duplicate entry.
- [ ] Popup footer **"Open web UI ↗"** opens the bundled web UI
      (`safari-web-extension://<id>/web/index.html`) in a new tab titled
      "gitmarks" (Safari leaves the address bar blank for extension
      pages). It lists your bookmarks with **no PAT form** and no
      **Sign out** button, and the list fits the window — long titles
      truncate instead of pushing the page sideways. Before setup it
      shows "gitmarks isn't set up yet" with
      **Open gitmarks settings** (which opens the options page).
- [ ] In the bundled web UI, add a tag to a bookmark via bulk actions →
      one commit lands (proves writes work from the extension page under
      the manifest CSP).

**Expected absences (not failures):**

- [ ] No native-tree import on setup, no ⌘D sync, no remote→Safari
      bookmark sync — see "save-only client" above.

## Architecture

`@gitmarks/extension-safari` is a thin shell over
`@gitmarks/extension-shared`, like the Chrome/Firefox shells but with no
background entry:

```
packages/extension-safari/
├── manifest.json             # MV3, no background, no bookmarks/alarms perms
├── vite.config.ts            # plain Vite, popup + options entries only
├── scripts/copy-html.mjs     # pulls popup.html/options.html from extension-shared
├── scripts/copy-manifest.mjs # copies manifest.json + icons/ into dist/
│                             # (build then runs ../../scripts/copy-web.mjs → dist/web/)
├── src/
│   ├── popup.ts              # → @gitmarks/extension-shared/popup
│   └── options.ts            # → @gitmarks/extension-shared/options
└── xcode/                    # (git-ignored) generated by safari-web-extension-converter
```
