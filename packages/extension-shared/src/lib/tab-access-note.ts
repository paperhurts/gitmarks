/** storage.local key: true once the Safari tab-access explanation has been shown. */
export const TAB_ACCESS_NOTE_SEEN_KEY = "gitmarks:tabAccessNoteSeen";

/**
 * Shown once, before the first "Save all tabs" in Safari.
 *
 * Safari hands out tab addresses per website, so reading every open tab makes
 * it ask for website access — and after a permanent grant its Settings say the
 * extension "can see your browsing history on all websites you visit". Seeing
 * that with no explanation reads as spying, so say what is read, when, where
 * it goes, and how to take the access back, before Safari asks.
 */
export const SAFARI_TAB_ACCESS_NOTE =
  "Safari will ask to let gitmarks see your open tabs. gitmarks reads their " +
  "titles and addresses only when you click Save all tabs, and sends them only " +
  "to your GitHub repo. To take it back: Safari Settings → Extensions → " +
  "gitmarks → Edit Websites.";

export const TAB_ACCESS_CONFIRM_LABEL = "OK, save all tabs";

/** Safari serves extension pages (and so `runtime.getURL`) from this scheme. */
export function isSafariExtensionUrl(url: string): boolean {
  return url.startsWith("safari-web-extension://");
}

export interface TabAccessPrimer {
  /**
   * Call first in the "Save all tabs" click handler. Returns true when this
   * click was spent showing the explanation — the caller must stop and let
   * the next click (a fresh user gesture) do the real work.
   *
   * Synchronous on purpose: the caller's permissions.request() has to run in
   * the same gesture with no `await` before it (see tabs-permission.ts).
   */
  intercept(button: HTMLButtonElement, status: HTMLElement): boolean;
}

/**
 * @param needed  true when the explanation still has to be shown (Safari, and
 *                not seen before); false makes `intercept` a no-op.
 * @param markSeen  persists that it was shown, so it appears once per install.
 */
export function createTabAccessPrimer(needed: boolean, markSeen: () => unknown): TabAccessPrimer {
  let pending = needed;
  return {
    intercept(button, status) {
      if (!pending) return false;
      pending = false;
      status.className = "note";
      status.textContent = SAFARI_TAB_ACCESS_NOTE;
      button.textContent = TAB_ACCESS_CONFIRM_LABEL;
      void markSeen();
      return true;
    },
  };
}
