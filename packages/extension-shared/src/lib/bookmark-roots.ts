import type { Bookmarks } from "webextension-polyfill";

type Role = "bar" | "other";

// The "bookmarks toolbar" and "other bookmarks" root folders are not at fixed
// node ids, so we can't hardcode Chrome's usual ones:
//   Chrome:  usually "1" (Bookmarks Bar) and "2" (Other Bookmarks)
//   Edge:    seen in a real profile as "1" (Favorites bar), "375" (Other favorites)
//   Firefox: "toolbar_____" (Toolbar),   "unfiled_____" (Other Bookmarks)
// Firefox's other roots ("menu________", "mobile______") are not synced — we
// map the toolbar to root ("") and unfiled to "_other", matching Chrome.
//
// Chromium 134+ (Chrome, Edge, Brave) says what each root is through
// `folderType`. A node that declares one is classified by it alone; a node
// without one (Firefox, older Chromium) falls back to the known ids. The
// polyfill's types don't know `folderType`, hence the local read.
function folderTypeOf(node: Bookmarks.BookmarkTreeNode): string | null {
  const value = (node as { folderType?: unknown }).folderType;
  return typeof value === "string" ? value : null;
}

// startsWith (rather than the exact 12-char Firefox IDs) guards against
// miscounting underscores; user-created folders never use these reserved IDs,
// and we only ever scan the tree root's direct children here.
function roleFromId(id: string): Role | null {
  if (id === "1" || id.startsWith("toolbar")) return "bar";
  if (id === "2" || id.startsWith("unfiled")) return "other";
  return null;
}

function classifyRoot(node: Bookmarks.BookmarkTreeNode): Role | null {
  const folderType = folderTypeOf(node);
  if (folderType == null) return roleFromId(node.id);
  if (folderType === "bookmarks-bar") return "bar";
  if (folderType === "other") return "other";
  return null; // "mobile", "managed", or a type added later: not synced.
}

// Chromium may list several folders of one type (account and local copies).
// Keep the legacy id when it is among them, so an install that already maps
// its bookmarks under "1"/"2" stays on those folders; otherwise take the
// first in tree order.
const LEGACY_ID: Record<Role, string> = { bar: "1", other: "2" };

function pickRoot(
  rootChildren: Bookmarks.BookmarkTreeNode[],
  role: Role,
): string | null {
  const matches = rootChildren.filter((c) => classifyRoot(c) === role);
  const legacy = matches.find((c) => c.id === LEGACY_ID[role]);
  return (legacy ?? matches[0])?.id ?? null;
}

/**
 * Find the toolbar ("bar") and other-bookmarks root IDs among the bookmark
 * tree root's direct children. Works on Chromium browsers and Firefox. Throws
 * (with the ids, titles and folder types it actually saw) if either root is
 * missing.
 */
export function findRootIds(
  rootChildren: Bookmarks.BookmarkTreeNode[],
): { bar: string; other: string } {
  const bar = pickRoot(rootChildren, "bar");
  const other = pickRoot(rootChildren, "other");
  if (bar == null || other == null) {
    const seen = rootChildren
      .map((c) => {
        const folderType = folderTypeOf(c);
        return `${c.id}:${c.title}${folderType == null ? "" : ` [${folderType}]`}`;
      })
      .join(", ");
    throw new Error(
      `could not find the bookmarks toolbar / other-bookmarks roots in the tree (saw: ${seen})`,
    );
  }
  return { bar, other };
}
