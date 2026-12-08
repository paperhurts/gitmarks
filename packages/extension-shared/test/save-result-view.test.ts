import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Bookmark } from "@gitmarks/core";
import { applySaveResult, applySaveAllResult } from "../src/lib/save-result-view.js";

// applySaveResult ignores the bookmark payload; a cast keeps the fixture terse.
const okResult = { ok: true as const, bookmark: {} as Bookmark, outcome: "added" as const };

function makeDom(): { saveBtn: HTMLButtonElement; status: HTMLElement } {
  const saveBtn = document.createElement("button");
  saveBtn.disabled = true;
  saveBtn.textContent = "saving…";
  const status = document.createElement("p");
  return { saveBtn, status };
}

describe("applySaveResult", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("on success: shows saved, relabels button, marks it done, and auto-closes", () => {
    const { saveBtn, status } = makeDom();
    const closePopup = vi.fn();

    applySaveResult(saveBtn, status, okResult, { closePopup, closeDelayMs: 1200 });

    expect(status.className).toBe("ok");
    expect(status.textContent).toBe("✓ saved");
    expect(saveBtn.textContent).toBe("Saved ✓");
    // No longer stuck on "saving…"; the `done` class cancels the progress cursor.
    expect(saveBtn.classList.contains("done")).toBe(true);

    // Popup is not dismissed before the delay elapses...
    expect(closePopup).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1200);
    // ...and exactly once after.
    expect(closePopup).toHaveBeenCalledTimes(1);
  });

  it("on an update of an existing bookmark: says the tags were updated", () => {
    const { saveBtn, status } = makeDom();
    applySaveResult(saveBtn, status, { ...okResult, outcome: "updated" }, { closePopup: vi.fn() });
    expect(status.textContent).toBe("✓ tags updated");
    expect(saveBtn.textContent).toBe("Saved ✓");
  });

  it("when nothing needed saving: says it was already saved, and still closes", () => {
    const { saveBtn, status } = makeDom();
    const closePopup = vi.fn();
    applySaveResult(saveBtn, status, { ...okResult, outcome: "unchanged" }, { closePopup, closeDelayMs: 1200 });
    expect(status.className).toBe("ok");
    expect(status.textContent).toBe("✓ already saved");
    expect(saveBtn.textContent).toBe("Saved ✓");
    vi.advanceTimersByTime(1200);
    expect(closePopup).toHaveBeenCalledTimes(1);
  });

  it("on failure: surfaces the message, re-enables the button, never closes", () => {
    const { saveBtn, status } = makeDom();
    const closePopup = vi.fn();

    applySaveResult(
      saveBtn,
      status,
      { ok: false, kind: "unknown", message: "boom" },
      { closePopup },
    );

    expect(status.className).toBe("err");
    expect(status.textContent).toBe("boom");
    expect(saveBtn.disabled).toBe(false);
    expect(saveBtn.textContent).toBe("Try again");
    expect(saveBtn.classList.contains("done")).toBe(false);

    vi.advanceTimersByTime(10_000);
    expect(closePopup).not.toHaveBeenCalled();
  });
});

describe("applySaveAllResult", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reports the saved count and auto-closes", () => {
    const { saveBtn, status } = makeDom();
    const closePopup = vi.fn();

    applySaveAllResult(
      saveBtn,
      status,
      { ok: true, saved: 3, skippedUnsafe: 0, skippedDuplicate: 0, total: 3 },
      { closePopup, closeDelayMs: 1200 },
    );

    expect(status.className).toBe("ok");
    expect(status.textContent).toBe("✓ saved 3 tabs");
    expect(saveBtn.textContent).toBe("Saved ✓");
    expect(saveBtn.classList.contains("done")).toBe(true);

    vi.advanceTimersByTime(1200);
    expect(closePopup).toHaveBeenCalledTimes(1);
  });

  it("appends a skipped count and singularizes 'tab'", () => {
    const { saveBtn, status } = makeDom();
    applySaveAllResult(
      saveBtn,
      status,
      { ok: true, saved: 1, skippedUnsafe: 1, skippedDuplicate: 2, total: 4 },
      { closePopup: vi.fn() },
    );
    expect(status.textContent).toBe("✓ saved 1 tab (skipped 3)");
  });

  it("when every tab was already saved: says nothing was new instead of 'saved 0 tabs'", () => {
    const { saveBtn, status } = makeDom();
    const closePopup = vi.fn();
    applySaveAllResult(
      saveBtn,
      status,
      { ok: true, saved: 0, skippedUnsafe: 0, skippedDuplicate: 4, total: 4 },
      { closePopup, closeDelayMs: 1200 },
    );
    expect(status.className).toBe("ok");
    expect(status.textContent).toBe("✓ nothing new to save (skipped 4)");
    expect(saveBtn.textContent).toBe("Nothing new");
    expect(saveBtn.classList.contains("done")).toBe(true);
    vi.advanceTimersByTime(1200);
    expect(closePopup).toHaveBeenCalledTimes(1);
  });

  it("when there was no saveable tab at all: says so, rather than 'nothing new'", () => {
    const { saveBtn, status } = makeDom();
    applySaveAllResult(
      saveBtn,
      status,
      { ok: true, saved: 0, skippedUnsafe: 0, skippedDuplicate: 0, total: 0 },
      { closePopup: vi.fn() },
    );
    expect(status.className).toBe("ok");
    expect(status.textContent).toBe("no tabs to save");
    expect(saveBtn.textContent).toBe("Nothing to save");
  });

  describe("tabs that came back with no address", () => {
    it("when none could be read: states it without calling it an error, offers a retry, and stays open", () => {
      const { saveBtn, status } = makeDom();
      const closePopup = vi.fn();
      applySaveAllResult(
        saveBtn,
        status,
        { ok: true, saved: 0, skippedUnsafe: 0, skippedDuplicate: 0, total: 0 },
        { closePopup, unreadableTabs: 3 },
      );
      // Not styled as an error, and no claim about why: an empty tab has no
      // address either.
      expect(status.className).toBe("");
      expect(status.textContent).toBe(
        "Nothing saved: 3 tabs had no readable address. Check gitmarks' website access and try again.",
      );
      expect(saveBtn.disabled).toBe(false);
      expect(saveBtn.textContent).toBe("Try again");
      expect(saveBtn.classList.contains("done")).toBe(false);
      vi.advanceTimersByTime(10_000);
      expect(closePopup).not.toHaveBeenCalled();
    });

    it("when some were saved: reports the save and mentions the rest", () => {
      const { saveBtn, status } = makeDom();
      applySaveAllResult(
        saveBtn,
        status,
        { ok: true, saved: 2, skippedUnsafe: 0, skippedDuplicate: 1, total: 3 },
        { closePopup: vi.fn(), unreadableTabs: 1 },
      );
      expect(status.className).toBe("ok");
      expect(status.textContent).toBe("✓ saved 2 tabs (skipped 1); 1 tab had no readable address");
      expect(saveBtn.textContent).toBe("Saved ✓");
    });

    it("when the readable ones were all saved already: mentions the rest too", () => {
      const { saveBtn, status } = makeDom();
      applySaveAllResult(
        saveBtn,
        status,
        { ok: true, saved: 0, skippedUnsafe: 0, skippedDuplicate: 2, total: 2 },
        { closePopup: vi.fn(), unreadableTabs: 4 },
      );
      expect(status.textContent).toBe("✓ nothing new to save (skipped 2); 4 tabs had no readable address");
    });
  });

  it("on failure: surfaces the message and re-enables the button", () => {
    const { saveBtn, status } = makeDom();
    const closePopup = vi.fn();
    applySaveAllResult(
      saveBtn,
      status,
      { ok: false, kind: "auth", message: "bad token" },
      { closePopup },
    );

    expect(status.className).toBe("err");
    expect(status.textContent).toBe("bad token");
    expect(saveBtn.disabled).toBe(false);
    expect(saveBtn.textContent).toBe("Try again");

    vi.advanceTimersByTime(10_000);
    expect(closePopup).not.toHaveBeenCalled();
  });
});
