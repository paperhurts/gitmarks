/** The browsers a write can be attributed to. */
export type BrowserLabel = "chrome" | "firefox" | "safari" | "brave" | "edge";

/**
 * Which browser this extension is running in.
 *
 * `extensionUrl` is the extension's own base URL (`browser.runtime.getURL("")`):
 * Firefox serves extension pages from `moz-extension://`, Safari from
 * `safari-web-extension://`. Everything else is a Chromium browser, and those
 * all share `chrome-extension://`, so they are told apart by `uaBrands` — the
 * brand names from `navigator.userAgentData.brands`, which Brave and Edge add
 * their own name to. Anything unrecognised is "chrome".
 *
 * Brands are used rather than `navigator.brave` because one install must
 * always get one label, and brands are readable in both the popup and the
 * background worker.
 *
 * Checked against a real Brave (154): "Brave" is in the list in pages and in
 * workers. "Microsoft Edge" is the name Microsoft documents; it has not been
 * run against a real Edge. A browser that reports neither is "chrome".
 */
export function browserLabel(
  extensionUrl: string,
  uaBrands: readonly string[] = [],
): BrowserLabel {
  if (extensionUrl.startsWith("moz-extension://")) return "firefox";
  if (extensionUrl.startsWith("safari-web-extension://")) return "safari";
  if (uaBrands.includes("Brave")) return "brave";
  if (uaBrands.includes("Microsoft Edge")) return "edge";
  return "chrome";
}

declare const writeSourceBrand: unique symbol;

/**
 * `<browser>@<machineId>`, e.g. `safari@VRR41RBD`: who made a write. It is the
 * `added_from` of every bookmark this install creates and the suffix of its
 * commit messages, so the user's git history says which browser on which
 * machine did what.
 *
 * Branded so a bare machine id can't be passed where a source is expected —
 * that would write an `added_from` the core schema rejects on the next read.
 */
export type WriteSource = string & { readonly [writeSourceBrand]: true };

export function writeSource(browser: BrowserLabel, machineId: string): WriteSource {
  return `${browser}@${machineId}` as WriteSource;
}
