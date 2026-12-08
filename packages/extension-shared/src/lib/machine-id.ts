import browser from "webextension-polyfill";
import { browserLabel, writeSource, type WriteSource } from "./write-source.js";

const KEY = "gitmarks:machineId";
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32

function newId(): string {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const b of bytes) out += ALPHABET.charAt(b & 31);
  return out;
}

export async function getMachineId(): Promise<string> {
  const stored = await browser.storage.local.get(KEY);
  const existing = stored[KEY];
  if (typeof existing === "string" && /^[0-9A-HJKMNP-TV-Z]{8}$/.test(existing)) {
    return existing;
  }
  const fresh = newId();
  await browser.storage.local.set({ [KEY]: fresh });
  return fresh;
}

/**
 * Brand names from User-Agent Client Hints ("Chromium", "Brave", "Microsoft
 * Edge", …). Available in pages and workers on Chromium browsers; empty on
 * Firefox and Safari, which don't implement it.
 */
function uaBrands(): string[] {
  const nav = globalThis.navigator as
    | { userAgentData?: { brands?: ReadonlyArray<{ brand?: unknown }> } }
    | undefined;
  const brands = nav?.userAgentData?.brands ?? [];
  return brands.map((b) => b.brand).filter((b): b is string => typeof b === "string");
}

/**
 * This install's `<browser>@<machineId>`. Call it at the edges (popup click
 * handlers, the background entry) and pass the result down — the save,
 * listener and reconcile code takes it as an argument so it stays testable.
 */
export async function getWriteSource(): Promise<WriteSource> {
  const label = browserLabel(browser.runtime.getURL(""), uaBrands());
  return writeSource(label, await getMachineId());
}
