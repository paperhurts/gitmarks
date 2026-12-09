import { describe, it, expect, vi } from "vitest";
import {
  SAFARI_TAB_ACCESS_NOTE,
  TAB_ACCESS_CONFIRM_LABEL,
  createTabAccessPrimer,
  isSafariExtensionUrl,
} from "../src/lib/tab-access-note.js";

function makeDom(): { button: HTMLButtonElement; status: HTMLElement } {
  const button = document.createElement("button");
  button.textContent = "Save all tabs";
  const status = document.createElement("p");
  return { button, status };
}

describe("isSafariExtensionUrl", () => {
  it("is true only for Safari's extension scheme", () => {
    expect(isSafariExtensionUrl("safari-web-extension://ABC-123/")).toBe(true);
    expect(isSafariExtensionUrl("chrome-extension://abcdef/")).toBe(false);
    expect(isSafariExtensionUrl("moz-extension://abcdef/")).toBe(false);
    expect(isSafariExtensionUrl("")).toBe(false);
  });
});

describe("createTabAccessPrimer", () => {
  it("spends the first click on the explanation, then lets the next one through", () => {
    const { button, status } = makeDom();
    const markSeen = vi.fn();
    const primer = createTabAccessPrimer(true, markSeen);

    expect(primer.intercept(button, status)).toBe(true);
    expect(status.className).toBe("note");
    expect(status.textContent).toBe(SAFARI_TAB_ACCESS_NOTE);
    expect(button.textContent).toBe(TAB_ACCESS_CONFIRM_LABEL);
    expect(markSeen).toHaveBeenCalledTimes(1);

    // Second click: no longer intercepted, nothing re-marked.
    expect(primer.intercept(button, status)).toBe(false);
    expect(markSeen).toHaveBeenCalledTimes(1);
  });

  it("is a no-op when not needed (other browsers, or already seen)", () => {
    const { button, status } = makeDom();
    const markSeen = vi.fn();
    const primer = createTabAccessPrimer(false, markSeen);

    expect(primer.intercept(button, status)).toBe(false);
    expect(status.textContent).toBe("");
    expect(button.textContent).toBe("Save all tabs");
    expect(markSeen).not.toHaveBeenCalled();
  });

  it("returns synchronously so the caller's permission request keeps the user gesture", () => {
    const { button, status } = makeDom();
    // markSeen is async storage in production; intercept must not wait on it.
    const primer = createTabAccessPrimer(true, () => new Promise(() => {}));

    expect(primer.intercept(button, status)).toBe(true);
  });

  it("tells the user what is read, when, where it goes, and how to revoke", () => {
    expect(SAFARI_TAB_ACCESS_NOTE).toMatch(/titles and addresses/);
    expect(SAFARI_TAB_ACCESS_NOTE).toMatch(/only when you click Save all tabs/);
    expect(SAFARI_TAB_ACCESS_NOTE).toMatch(/only to your GitHub repo/);
    expect(SAFARI_TAB_ACCESS_NOTE).toMatch(/Edit Websites/);
  });
});
