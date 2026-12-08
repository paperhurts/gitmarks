import browser from "webextension-polyfill";
import { browserLabelFromExtensionUrl, writeSource, type WriteSource } from "./write-source.js";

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
 * This install's `<browser>@<machineId>`. Call it at the edges (popup click
 * handlers, the background entry) and pass the result down — the save,
 * listener and reconcile code takes it as an argument so it stays testable.
 */
export async function getWriteSource(): Promise<WriteSource> {
  const label = browserLabelFromExtensionUrl(browser.runtime.getURL(""));
  return writeSource(label, await getMachineId());
}
