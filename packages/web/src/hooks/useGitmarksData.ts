import { useCallback, useEffect, useRef, useState } from "react";
import {
  GitHubNotFoundError,
  bookmarksFileSchema,
  tagsFileSchema,
} from "@gitmarks/core";
import type { BookmarksFile, GitHubClient, TagsFile } from "@gitmarks/core";

const EMPTY_BOOKMARKS: BookmarksFile = { version: 1, updated_at: "", bookmarks: [] };
const EMPTY_TAGS: TagsFile = { version: 1, tags: {} };

interface Loaded<T> {
  data: T;
  etag: string;
  sha: string;
}

interface Schema<T> {
  safeParse(
    data: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: Array<{ message: string }> } };
}

/**
 * Remote files are untrusted until they pass their schema: everything that
 * comes back from GitHub (initial load, refresh, and the file a write was
 * applied to) goes through here before it is rendered or built upon.
 *
 * Returns the parsed copy, which holds only the fields the schema knows. Use
 * it for rendering; never write it back (see onValidated).
 */
function validated<T>(schema: Schema<T>, data: unknown, name: string): T {
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    throw new Error(
      `${name} failed schema validation: ${parsed.error.issues[0]?.message ?? "unknown"}`,
    );
  }
  return parsed.data;
}

/**
 * Wrap a mutator so it only runs once the file it is given has passed its
 * schema: a malformed remote file fails the write instead of being rewritten.
 *
 * The mutator gets the ORIGINAL object, not the parsed copy. Parsing drops
 * every field the schema doesn't know, and what the mutator returns is what
 * gets written — so mutating the copy would silently erase, for all devices,
 * any field a newer client or a hand edit had added. Validation here is a
 * gate, not a filter. (It also leaves GitHubClient.update's "same object back
 * means nothing to write" contract untouched.)
 */
function onValidated<T>(schema: Schema<T>, name: string, mutate: (f: T) => T): (current: T) => T {
  return (current) => {
    validated(schema, current, name);
    return mutate(current);
  };
}

async function readBookmarksOrEmpty(client: GitHubClient): Promise<Loaded<BookmarksFile>> {
  try {
    const result = await client.read<unknown>("bookmarks.json");
    const data = validated(bookmarksFileSchema, result.data, "bookmarks.json");
    return { data, etag: result.etag, sha: result.sha };
  } catch (err) {
    if (err instanceof GitHubNotFoundError) return { data: EMPTY_BOOKMARKS, etag: "", sha: "" };
    throw err;
  }
}

async function readTagsOrEmpty(client: GitHubClient): Promise<Loaded<TagsFile>> {
  try {
    const result = await client.read<unknown>("tags.json");
    const data = validated(tagsFileSchema, result.data, "tags.json");
    return { data, etag: result.etag, sha: result.sha };
  } catch (err) {
    if (err instanceof GitHubNotFoundError) return { data: EMPTY_TAGS, etag: "", sha: "" };
    throw err;
  }
}

type WriteMessage<T> = string | ((next: T, current: T) => string);

export interface UseGitmarksData {
  bookmarksFile: BookmarksFile | null;
  tagsFile: TagsFile | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /**
   * `message` may be a function: GitHubClient.update calls it after `mutate`,
   * with the file being written and the one it replaces, so a commit message
   * can report what the write actually did.
   */
  writeBookmarks: (
    mutate: (f: BookmarksFile) => BookmarksFile,
    message: WriteMessage<BookmarksFile>,
  ) => Promise<void>;
  writeTags: (
    mutate: (f: TagsFile) => TagsFile,
    message: WriteMessage<TagsFile>,
  ) => Promise<void>;
}

export function useGitmarksData(client: GitHubClient): UseGitmarksData {
  const [bookmarks, setBookmarks] = useState<Loaded<BookmarksFile> | null>(null);
  const [tags, setTags] = useState<Loaded<TagsFile> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const loadInitial = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // 404 on either file is treated as empty — a freshly-set-up repo may not
      // have bookmarks.json yet (extension creates it on first save) or tags.json
      // (created on first tag-manager mutation). Schema failures and all other
      // errors propagate to the catch block and surface as an error message.
      const [b, t] = await Promise.all([
        readBookmarksOrEmpty(client),
        readTagsOrEmpty(client),
      ]);
      if (!mounted.current) return;
      setBookmarks({ data: b.data, etag: b.etag, sha: b.sha });
      setTags({ data: t.data, etag: t.etag, sha: t.sha });
    } catch (err) {
      if (!mounted.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [client]);

  const refresh = useCallback(async () => {
    if (bookmarks == null) return loadInitial();
    setError(null);
    try {
      const [b, t] = await Promise.all([
        client.readIfChanged<BookmarksFile>("bookmarks.json", bookmarks.etag),
        tags != null && tags.etag.length > 0
          ? client.readIfChanged<TagsFile>("tags.json", tags.etag)
          : client.read<TagsFile>("tags.json").catch(() => null),
      ]);
      const nextBookmarks =
        b != null
          ? { data: validated(bookmarksFileSchema, b.data, "bookmarks.json"), etag: b.etag, sha: b.sha }
          : null;
      const nextTags =
        t != null
          ? { data: validated(tagsFileSchema, t.data, "tags.json"), etag: t.etag, sha: t.sha }
          : null;
      if (!mounted.current) return;
      if (nextBookmarks != null) setBookmarks(nextBookmarks);
      if (nextTags != null) setTags(nextTags);
    } catch (err) {
      if (!mounted.current) return;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [bookmarks, tags, client, loadInitial]);

  const writeBookmarks = useCallback(
    async (mutate: (f: BookmarksFile) => BookmarksFile, message: WriteMessage<BookmarksFile>) => {
      const result = await client.update<BookmarksFile>(
        "bookmarks.json",
        onValidated(bookmarksFileSchema, "bookmarks.json", mutate),
        message,
      );
      const data = validated(bookmarksFileSchema, result.data, "bookmarks.json");
      if (!mounted.current) return;
      setBookmarks({ data, etag: result.etag, sha: result.sha });
    },
    [client],
  );

  const writeTags = useCallback(
    async (mutate: (f: TagsFile) => TagsFile, message: WriteMessage<TagsFile>) => {
      const apply = () =>
        client.update<TagsFile>("tags.json", onValidated(tagsFileSchema, "tags.json", mutate), message);
      let result: Awaited<ReturnType<typeof apply>>;
      try {
        result = await apply();
      } catch (err) {
        if (!(err instanceof GitHubNotFoundError)) throw err;
        // The repo has no tags.json yet (the page was rendered from an empty
        // in-memory one). Create it, then apply the change to it.
        await client.write<TagsFile>("tags.json", EMPTY_TAGS, "web: initialize tags.json");
        result = await apply();
      }
      const data = validated(tagsFileSchema, result.data, "tags.json");
      if (!mounted.current) return;
      setTags({ data, etag: result.etag, sha: result.sha });
    },
    [client],
  );

  useEffect(() => {
    mounted.current = true;
    void loadInitial();
    return () => {
      mounted.current = false;
    };
  }, [loadInitial]);

  return {
    bookmarksFile: bookmarks?.data ?? null,
    tagsFile: tags?.data ?? null,
    loading,
    error,
    refresh,
    writeBookmarks,
    writeTags,
  };
}
