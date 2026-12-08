import { describe, it, expect } from "vitest";
import { countTabsWithoutAddress } from "../src/lib/tab-addresses.js";

describe("countTabsWithoutAddress", () => {
  it("counts tabs whose url is missing or empty", () => {
    expect(
      countTabsWithoutAddress([
        { url: "https://a.example/" },
        {},
        { url: "" },
        { url: undefined },
        { url: "chrome://settings/" },
      ]),
    ).toBe(3);
  });

  it("does not count a Chromium tab that is still navigating", () => {
    expect(countTabsWithoutAddress([{ url: "", pendingUrl: "https://loading.example/" }])).toBe(0);
  });

  it("is zero for an empty window list or when every tab has an address", () => {
    expect(countTabsWithoutAddress([])).toBe(0);
    expect(countTabsWithoutAddress([{ url: "https://a.example/" }, { url: "about:blank" }])).toBe(0);
  });
});
