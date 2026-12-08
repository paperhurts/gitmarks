/** The part of a browser tab this module looks at. `pendingUrl` is Chromium-only. */
export interface TabAddress {
  url?: string | undefined;
  pendingUrl?: string | undefined;
}

/**
 * How many of `tabs` came back with no address at all, so "Save all tabs"
 * could not even consider them.
 *
 * A browser can withhold a tab's address from an extension (Safari grants
 * them per website). Whatever the reason, the popup reports the number as a
 * plain fact and does not claim to know why.
 *
 * A Chromium tab that is still navigating has an empty `url` and its
 * destination in `pendingUrl`. That is not a missing address, just one that
 * isn't committed yet, so it is not counted.
 */
export function countTabsWithoutAddress(tabs: readonly TabAddress[]): number {
  return tabs.filter(
    (t) => (t.url == null || t.url === "") && (t.pendingUrl == null || t.pendingUrl === ""),
  ).length;
}
