import { describe, it, expect } from "vitest";
import { bookmarkSchema } from "@gitmarks/core";
import { buildBookmark } from "../src/lib/bookmark-factory.js";
import { writeSource } from "../src/lib/write-source.js";

const source = writeSource("chrome", "ABCDE12F");

describe("buildBookmark", () => {
  it("produces a schema-valid bookmark", () => {
    const bm = buildBookmark({
      url: "https://example.com/article/",
      title: "Example",
      source,
      nowIso: "2026-05-23T14:32:11Z",
    });
    expect(() => bookmarkSchema.parse(bm)).not.toThrow();
  });

  it("normalizes the URL (strips trailing slash, drops non-hashbang fragments)", () => {
    const bm = buildBookmark({
      url: "https://example.com/article/#section",
      title: "Example",
      source,
      nowIso: "2026-05-23T14:32:11Z",
    });
    expect(bm.url).toBe("https://example.com/article");
  });

  it.each(["chrome", "firefox", "safari"] as const)(
    "sets added_from = %s@<machineId> when saved from that browser",
    (browserLabel) => {
      const bm = buildBookmark({
        url: "https://example.com/",
        title: "x",
        source: writeSource(browserLabel, "ABCDE12F"),
        nowIso: "2026-05-23T14:32:11Z",
      });
      expect(bm.added_from).toBe(`${browserLabel}@ABCDE12F`);
      expect(() => bookmarkSchema.parse(bm)).not.toThrow();
    },
  );

  it("sets folder to empty and tags to empty array", () => {
    const bm = buildBookmark({
      url: "https://example.com/",
      title: "x",
      source,
      nowIso: "2026-05-23T14:32:11Z",
    });
    expect(bm.folder).toBe("");
    expect(bm.tags).toEqual([]);
  });

  it("sets added_at == updated_at == nowIso", () => {
    const bm = buildBookmark({
      url: "https://example.com/",
      title: "x",
      source,
      nowIso: "2026-05-23T14:32:11Z",
    });
    expect(bm.added_at).toBe("2026-05-23T14:32:11Z");
    expect(bm.updated_at).toBe("2026-05-23T14:32:11Z");
  });

  it("strips tracking params when stripTrackingParams is true (issue #6)", () => {
    const bm = buildBookmark({
      url: "https://example.com/?utm_source=feed&q=real",
      title: "Article",
      source,
      nowIso: "2026-05-23T14:32:11Z",
      stripTrackingParams: true,
    });
    expect(bm.url).toBe("https://example.com/?q=real");
  });

  it("preserves tracking params when stripTrackingParams is false (default)", () => {
    const bm = buildBookmark({
      url: "https://example.com/?utm_source=feed",
      title: "Article",
      source,
      nowIso: "2026-05-23T14:32:11Z",
    });
    expect(bm.url).toBe("https://example.com/?utm_source=feed");
  });

  it("generates a fresh ULID each call", () => {
    const a = buildBookmark({
      url: "https://example.com/",
      title: "x",
      source,
      nowIso: "2026-05-23T14:32:11Z",
    });
    const b = buildBookmark({
      url: "https://example.com/",
      title: "x",
      source,
      nowIso: "2026-05-23T14:32:11Z",
    });
    expect(a.id).not.toBe(b.id);
  });

  it("throws when given a javascript: URL", () => {
    expect(() =>
      buildBookmark({
        url: "javascript:alert(1)",
        title: "Evil",
        source,
        nowIso: "2026-05-23T14:32:11Z",
      }),
    ).toThrow(/unsafe URL scheme/i);
  });

  it("throws when given a data: URL", () => {
    expect(() =>
      buildBookmark({
        url: "data:text/html,<script>alert(1)</script>",
        title: "Evil",
        source,
        nowIso: "2026-05-23T14:32:11Z",
      }),
    ).toThrow(/unsafe URL scheme/i);
  });
});
