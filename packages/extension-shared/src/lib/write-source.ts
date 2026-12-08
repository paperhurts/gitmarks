/** The browsers gitmarks ships an extension shell for. */
export type BrowserLabel = "chrome" | "firefox" | "safari";

/**
 * Which browser this extension is running in, read from the scheme of its own
 * base URL (`browser.runtime.getURL("")`): Firefox serves extension pages from
 * `moz-extension://`, Safari from `safari-web-extension://`. Everything else
 * (`chrome-extension://`, which Chromium derivatives such as Brave and Edge
 * share) is "chrome".
 */
export function browserLabelFromExtensionUrl(extensionUrl: string): BrowserLabel {
  if (extensionUrl.startsWith("moz-extension://")) return "firefox";
  if (extensionUrl.startsWith("safari-web-extension://")) return "safari";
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
