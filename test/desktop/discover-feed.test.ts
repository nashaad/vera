import { expect, test } from "bun:test";
import fixture from "../../extensions/discover/fixture.json";
import { parseFeed } from "../../extensions/discover/feed.ts";
import { loadFeed } from "../../extensions/discover/page-server.ts";

test("Discover validates its fixture feed", () => {
    const posts = parseFeed(fixture);
    expect(posts?.[0]?.points[0]?.id).toBe("example-model");
    expect(posts?.[0]?.url).toBe("https://example.com/vera/discover/example-comparison");
    expect(posts?.[0]?.index).toBe("Agent Arena Index");
    expect(posts?.[0]?.points[0]?.provider).toBe("Example provider one");
    expect(parseFeed({ posts: [{ ...fixture.posts[0], url: "http://example.com/post" }] })).toBeUndefined();
    expect(parseFeed({ posts: [{ ...fixture.posts[0], url: "not a url" }] })).toBeUndefined();
    expect(parseFeed({ posts: [{ ...fixture.posts[0], points: [{ ...fixture.posts[0]!.points[0], score: NaN }] }] })).toBeUndefined();
    expect(parseFeed({ posts: Array.from({ length: 101 }, () => fixture.posts[0]) })).toBeUndefined();
});

test("Discover accepts a valid configured HTTPS feed and falls back on errors", async () => {
    const external = { posts: [{ ...fixture.posts[0], title: "External comparison" }] };
    const success = async () => Response.json(external);
    expect(await loadFeed("https://example.com/feed.json", success)).toEqual(external);
    const failure = async () => { throw new Error("unavailable"); };
    expect(await loadFeed("https://example.com/feed.json", failure)).toEqual(fixture);
    expect(await loadFeed("http://example.com/feed.json", failure)).toEqual(fixture);
    const invalid = async () => Response.json({ posts: "invalid" });
    expect(await loadFeed("https://example.com/feed.json", invalid)).toEqual(fixture);
    const large = async () => new Response("x".repeat(1024 * 1024 + 1));
    expect(await loadFeed("https://example.com/feed.json", large)).toEqual(fixture);
});
