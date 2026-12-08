import { test, expect } from "./fixtures";

// Real-browser check of who a write is attributed to.
//
// The unit tests cover the label logic against a stubbed runtime.getURL. This
// runs the shipped background bundle in a real Chromium, with only GitHub's
// API replaced (on the worker's own fetch), and reads what it tried to commit.
//
// Path exercised: a bookmark already in the native tree + completing setup →
// storage.onChanged → reconcile → GitHubClient writes. It is the same trigger
// as reconcile-roundtrip.spec.ts, which needs live credentials and so skips
// in CI.
//
// The mock and its record live on the worker's global scope, so they do not
// survive a worker restart. Chromium only stops an idle extension worker after
// 30 seconds, so every wait here is kept well under that, and a lost mock is
// reported as such instead of as a confusing TypeError. (After a restart the
// worker would be talking to the real API again, with the made-up token and
// repo below: GitHub would just reject it.)

interface SeenWrites {
  machineId: string | undefined;
  puts: Array<{ message: string; entries: Array<[url: string, addedFrom: string]> }>;
}

test.describe("write attribution (real service worker, mocked GitHub)", () => {
  test("commits and added_from carry chrome@<this install's machine id>", async ({ serviceWorker }) => {
    const url = `https://e2e.gitmarks.test/attribution-${Date.now()}`;

    // 1) A minimal GitHub Contents API for bookmarks.json on the worker's
    //    fetch: 404 until first written, SHA-checked PUTs (409 on a stale SHA,
    //    as GitHub does), and a record of every PUT body.
    await serviceWorker.evaluate(() => {
      const g = globalThis as unknown as { __puts: Array<{ message: string; content: string }> };
      g.__puts = [];
      let file: { content: string; sha: string } | null = null;
      let writes = 0;
      const real = globalThis.fetch.bind(globalThis);
      const json = (body: unknown, status: number, etag?: string): Response =>
        new Response(JSON.stringify(body), {
          status,
          headers: { "Content-Type": "application/json", ...(etag != null ? { etag } : {}) },
        });

      globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const href =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (!/api\.github\.com\/repos\/[^/]+\/[^/]+\/contents\/bookmarks\.json/.test(href)) {
          return real(input, init);
        }
        if ((init?.method ?? "GET").toUpperCase() !== "PUT") {
          if (file == null) return json({ message: "Not Found" }, 404);
          return json({ content: file.content, sha: file.sha, encoding: "base64" }, 200, `"${file.sha}"`);
        }
        const body = JSON.parse(String(init?.body)) as { message: string; content: string; sha?: string };
        if (file != null && body.sha !== file.sha) return json({ message: "Conflict" }, 409);
        g.__puts.push({ message: body.message, content: body.content });
        writes += 1;
        file = { content: body.content, sha: `mock-sha-${writes}` };
        return json({ content: { sha: file.sha } }, 200, `"${file.sha}"`);
      };
    });

    // 2) A bookmark exists in the native tree before setup.
    await serviceWorker.evaluate(
      (u) => chrome.bookmarks.create({ parentId: "1", title: "attribution e2e", url: u }),
      url,
    );

    // 3) Complete setup. The worker's storage.onChanged handler runs reconcile,
    //    which uploads the local-only bookmark. (The token never leaves the
    //    worker: every request it would authorize is answered by the mock.)
    await serviceWorker.evaluate(() =>
      chrome.storage.local.set({
        "gitmarks:settings": {
          token: "e2e-not-a-real-token",
          owner: "e2e-owner",
          repo: "e2e-repo",
          branch: "main",
          stripTrackingParams: false,
        },
      }),
    );

    const seen = (): Promise<SeenWrites> =>
      serviceWorker.evaluate(async () => {
        const g = globalThis as unknown as { __puts?: Array<{ message: string; content: string }> };
        if (g.__puts == null) {
          throw new Error(
            "the service worker restarted mid-test: the GitHub mock and its record of writes are gone",
          );
        }
        const stored = await chrome.storage.local.get("gitmarks:machineId");
        return {
          machineId: stored["gitmarks:machineId"] as string | undefined,
          puts: g.__puts.map((p) => {
            const file = JSON.parse(atob(p.content)) as {
              bookmarks: Array<{ url: string; added_from: string }>;
            };
            return {
              message: p.message,
              entries: file.bookmarks.map((b): [string, string] => [b.url, b.added_from]),
            };
          }),
        };
      });

    // 4) Wait for the upload to land.
    await expect
      .poll(async () => (await seen()).puts.flatMap((p) => p.entries.map(([u]) => u)), {
        // Under Chromium's 30s idle limit for extension workers (see top).
        timeout: 20_000,
        message: "the background never uploaded the bookmark",
      })
      .toContain(url);

    const { machineId, puts } = await seen();
    expect(machineId).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    // Playwright's Chromium reports no vendor brand, so the label is "chrome".
    const source = `chrome@${machineId}`;

    // Every commit this install made names it…
    expect(puts.length).toBeGreaterThan(0);
    for (const put of puts) {
      expect(put.message.endsWith(source), `commit message: ${put.message}`).toBe(true);
    }
    // …and so does the entry it added.
    const latest = new Map(puts[puts.length - 1]!.entries);
    expect(latest.get(url)).toBe(source);
  });
});
