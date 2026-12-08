import type { SaveOutcome, SaveResult, SaveAllTabsResult } from "./save-flow.js";

const SAVE_STATUS: Record<SaveOutcome, string> = {
  added: "✓ saved",
  updated: "✓ tags updated",
  unchanged: "✓ already saved",
};

/**
 * Apply the outcome of a popup save to the button + status line.
 *
 * On success: show "✓ saved", relabel the button to "Saved ✓" and mark it
 * `done` (the CSS for `.done` cancels the disabled progress-cursor), then
 * auto-dismiss the popup after `closeDelayMs` so it gets out of the way. On
 * failure: surface the message and re-enable the button to retry.
 *
 * Extracted from popup.ts so these transitions are unit-testable without the
 * popup entry's top-level DOM bootstrap (issue #43). The success branch
 * previously left the button stuck on "saving…" with a progress cursor.
 */
export function applySaveResult(
  saveBtn: HTMLButtonElement,
  status: HTMLElement,
  result: SaveResult,
  options: { closePopup?: () => void; closeDelayMs?: number } = {},
): void {
  const { closePopup = () => window.close(), closeDelayMs = 1200 } = options;
  if (result.ok) {
    status.className = "ok";
    status.textContent = SAVE_STATUS[result.outcome];
    saveBtn.textContent = "Saved ✓";
    saveBtn.classList.add("done");
    // Delay leaves screen-reader users time to hear the status update; a no-op
    // when opened as a plain page (e2e) where window.close() does nothing.
    setTimeout(closePopup, closeDelayMs);
  } else {
    status.className = "err";
    status.textContent = result.message;
    saveBtn.disabled = false;
    saveBtn.textContent = "Try again";
  }
}

/**
 * Apply the outcome of a "save all tabs" batch to its button + status line.
 * Mirrors applySaveResult, but the success line reports counts (saved, and
 * how many were skipped as unsafe or duplicate). Issue #46. When nothing was
 * saved it says so, instead of "saved 0 tabs" under a "Saved ✓" button.
 *
 * `unreadableTabs` is how many tabs in the window came back without an
 * address (see countTabsWithoutAddress). A browser can withhold a tab's
 * address from an extension, so "nothing to save" may really mean "could not
 * look". The line states the number as a fact and points at website access
 * as something to check; it does not claim that access is the cause.
 */
export function applySaveAllResult(
  allBtn: HTMLButtonElement,
  status: HTMLElement,
  result: SaveAllTabsResult,
  options: { closePopup?: () => void; closeDelayMs?: number; unreadableTabs?: number } = {},
): void {
  const { closePopup = () => window.close(), closeDelayMs = 1200, unreadableTabs = 0 } = options;
  if (result.ok) {
    const skipped = result.skippedUnsafe + result.skippedDuplicate;
    const skippedNote = skipped > 0 ? ` (skipped ${skipped})` : "";
    const hidden = `${unreadableTabs} ${unreadableTabs === 1 ? "tab" : "tabs"}`;
    if (result.saved === 0 && skipped === 0 && unreadableTabs > 0) {
      // Nothing could be read. Neither a success nor an error we can name,
      // and not something to auto-close on: state it and let them retry.
      status.className = "";
      status.textContent =
        `Nothing saved: ${hidden} had no readable address. ` +
        "Check gitmarks' website access and try again.";
      allBtn.disabled = false;
      allBtn.textContent = "Try again";
      return;
    }
    status.className = "ok";
    const hiddenNote = unreadableTabs > 0 ? `; ${hidden} had no readable address` : "";
    if (result.saved === 0 && skipped === 0) {
      // The window had no saveable (http/https) tab at all.
      status.textContent = "no tabs to save";
      allBtn.textContent = "Nothing to save";
    } else if (result.saved === 0) {
      // Every saveable tab was already bookmarked.
      status.textContent = `✓ nothing new to save${skippedNote}${hiddenNote}`;
      allBtn.textContent = "Nothing new";
    } else {
      const tabWord = result.saved === 1 ? "tab" : "tabs";
      status.textContent = `✓ saved ${result.saved} ${tabWord}${skippedNote}${hiddenNote}`;
      allBtn.textContent = "Saved ✓";
    }
    allBtn.classList.add("done");
    setTimeout(closePopup, closeDelayMs);
  } else {
    status.className = "err";
    status.textContent = result.message;
    allBtn.disabled = false;
    allBtn.textContent = "Try again";
  }
}
