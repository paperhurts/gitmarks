import { describe, it, expect, vi } from "vitest";
import { getMachineId, getWriteSource } from "../src/lib/machine-id.js";

describe("machine-id", () => {
  it("generates an 8-char Crockford base32 id on first call", async () => {
    const id = await getMachineId();
    expect(id).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
  });

  it("returns the same id on subsequent calls", async () => {
    const a = await getMachineId();
    const b = await getMachineId();
    expect(a).toBe(b);
  });

  it("persists the id in browser.storage.local under 'gitmarks:machineId'", async () => {
    const id = await getMachineId();
    const stored = await browser.storage.local.get("gitmarks:machineId");
    expect(stored["gitmarks:machineId"]).toBe(id);
  });
});

describe("getWriteSource", () => {
  it.each([
    ["chrome-extension://abcdefghijklmnop/", "chrome"],
    ["moz-extension://0b5e7c1e-6d0a-4f43-9d8c-3c2f1a7e9b10/", "firefox"],
    ["safari-web-extension://7B0E2B4C-1F6D-4E0A-9C55-2D1E8A6F3B77/", "safari"],
  ])("labels a %s install as %s@<machineId>", async (baseUrl, label) => {
    vi.mocked(browser.runtime.getURL).mockReturnValueOnce(baseUrl);

    const source = await getWriteSource();

    expect(browser.runtime.getURL).toHaveBeenCalledWith("");
    expect(source).toBe(`${label}@${await getMachineId()}`);
  });
});
