import { describe, it, expect } from "vitest";
import { bookmarkSchema } from "@gitmarks/core";
import {
  browserLabelFromExtensionUrl,
  writeSource,
  type WriteSource,
} from "../src/lib/write-source.js";

describe("browserLabelFromExtensionUrl", () => {
  it.each([
    ["chrome-extension://abcdefghijklmnopabcdefghijklmnop/", "chrome"],
    ["moz-extension://0b5e7c1e-6d0a-4f43-9d8c-3c2f1a7e9b10/", "firefox"],
    ["safari-web-extension://7B0E2B4C-1F6D-4E0A-9C55-2D1E8A6F3B77/", "safari"],
  ] as const)("reads %s as %s", (url, label) => {
    expect(browserLabelFromExtensionUrl(url)).toBe(label);
  });

  it("works on a full page URL, not just the base", () => {
    expect(browserLabelFromExtensionUrl("moz-extension://0b5e7c1e/popup.html")).toBe("firefox");
  });

  it("falls back to chrome for anything it doesn't recognise", () => {
    expect(browserLabelFromExtensionUrl("")).toBe("chrome");
    expect(browserLabelFromExtensionUrl("https://example.com/")).toBe("chrome");
    // Only the scheme counts — a browser name elsewhere in the URL doesn't.
    expect(browserLabelFromExtensionUrl("chrome-extension://abc/moz-extension://x")).toBe("chrome");
  });
});

describe("writeSource", () => {
  it("joins browser and machine id as <browser>@<machineId>", () => {
    expect(writeSource("safari", "VRR41RBD")).toBe("safari@VRR41RBD");
  });

  it("can't be replaced by a bare machine id (checked by `pnpm typecheck`)", () => {
    // @ts-expect-error — a plain string must go through writeSource()
    const bare: WriteSource = "VRR41RBD";
    // What the type error prevents: an added_from the schema would reject.
    expect(bookmarkSchema.shape.added_from.safeParse(bare).success).toBe(false);
  });

  it.each(["chrome", "firefox", "safari"] as const)(
    "%s sources pass the core added_from schema",
    (browserLabel) => {
      const addedFrom = bookmarkSchema.shape.added_from;
      expect(addedFrom.safeParse(writeSource(browserLabel, "VRR41RBD")).success).toBe(true);
    },
  );
});
