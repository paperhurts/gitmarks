import { describe, it, expect } from "vitest";
import type { Bookmarks } from "webextension-polyfill";
import { findRootIds } from "../src/lib/bookmark-roots.js";

// `folderType` / `syncing` are Chromium 134+ fields the polyfill's types
// don't carry, so the fixtures add them loosely.
const node = (
  id: string,
  title: string,
  extra: { folderType?: string; syncing?: boolean } = {},
): Bookmarks.BookmarkTreeNode =>
  ({ id, title, ...extra }) as Bookmarks.BookmarkTreeNode;

describe("findRootIds", () => {
  it("finds Chrome's Bookmarks Bar (1) and Other Bookmarks (2)", () => {
    const children = [
      node("1", "Bookmarks Bar"),
      node("2", "Other Bookmarks"),
      node("3", "Mobile Bookmarks"),
    ];
    expect(findRootIds(children)).toEqual({ bar: "1", other: "2" });
  });

  it("finds Firefox's toolbar and unfiled roots (regression for #64-family Firefox support)", () => {
    const children = [
      node("toolbar_____", "Bookmarks Toolbar"),
      node("menu________", "Bookmarks Menu"),
      node("unfiled_____", "Other Bookmarks"),
      node("mobile______", "Mobile Bookmarks"),
    ];
    expect(findRootIds(children)).toEqual({
      bar: "toolbar_____",
      other: "unfiled_____",
    });
  });

  it("throws with the seen ids when a root is missing", () => {
    expect(() => findRootIds([node("menu________", "Bookmarks Menu")])).toThrow(
      /could not find.*menu________/,
    );
  });

  // The exact root children a real Edge profile returned on 2026-12-13:
  // "Other favorites" is not id "2", so the id lookup alone threw and every
  // native-tree sync path failed.
  it("finds Edge's roots by folderType when Other favorites is not id 2", () => {
    const children = [
      node("1", "Favorites bar", { folderType: "bookmarks-bar", syncing: true }),
      node("375", "Other favorites", { folderType: "other", syncing: true }),
    ];
    expect(findRootIds(children)).toEqual({ bar: "1", other: "375" });
  });

  it("classifies a node that declares a folderType by it alone, never by id", () => {
    const children = [
      node("7", "Bookmarks bar", { folderType: "bookmarks-bar" }),
      node("2", "Mobile bookmarks", { folderType: "mobile" }),
      node("1", "Managed bookmarks", { folderType: "managed" }),
      node("9", "Other bookmarks", { folderType: "other" }),
    ];
    expect(findRootIds(children)).toEqual({ bar: "7", other: "9" });
  });

  it("keeps the legacy ids when several folders share a type", () => {
    const children = [
      node("50", "Bookmarks bar", { folderType: "bookmarks-bar", syncing: true }),
      node("51", "Other bookmarks", { folderType: "other", syncing: true }),
      node("1", "Bookmarks bar", { folderType: "bookmarks-bar", syncing: false }),
      node("2", "Other bookmarks", { folderType: "other", syncing: false }),
    ];
    expect(findRootIds(children)).toEqual({ bar: "1", other: "2" });
  });

  it("takes the first folder of a type in tree order when no legacy id is among them", () => {
    const children = [
      node("40", "Bookmarks bar", { folderType: "bookmarks-bar", syncing: true }),
      node("41", "Other bookmarks", { folderType: "other", syncing: true }),
      node("60", "Bookmarks bar", { folderType: "bookmarks-bar", syncing: false }),
      node("61", "Other bookmarks", { folderType: "other", syncing: false }),
    ];
    expect(findRootIds(children)).toEqual({ bar: "40", other: "41" });
  });

  it("names the folder types it saw when a typed root is missing", () => {
    const children = [
      node("1", "Bookmarks bar", { folderType: "bookmarks-bar" }),
      node("2", "Mobile bookmarks", { folderType: "mobile" }),
    ];
    expect(() => findRootIds(children)).toThrow(
      /could not find.*1:Bookmarks bar \[bookmarks-bar\], 2:Mobile bookmarks \[mobile\]/,
    );
  });
});
