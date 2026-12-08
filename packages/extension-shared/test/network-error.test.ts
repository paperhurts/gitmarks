import { describe, it, expect } from "vitest";
import { isNetworkFailureMessage } from "../src/lib/network-error.js";

describe("isNetworkFailureMessage", () => {
  it.each([
    ["Chrome", "Failed to fetch"],
    ["Firefox", "NetworkError when attempting to fetch resource."],
    ["Safari", "Load failed"],
  ])("recognises %s's fetch-failure wording", (_browser, message) => {
    expect(isNetworkFailureMessage(message)).toBe(true);
  });

  it("does not match unrelated errors", () => {
    expect(isNetworkFailureMessage("boom")).toBe(false);
    expect(isNetworkFailureMessage("GitHub API error 500")).toBe(false);
  });
});
