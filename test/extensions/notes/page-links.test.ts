import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NoteLinks } from "../../../extensions/notes/browser/links.ts";
import { NotesApi, type LinkResolution } from "../../../extensions/notes/browser/api.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";

async function settle(): Promise<void> {
    await new Promise(resolve => setTimeout(resolve, 0));
}

describe("Notes links", () => {
    let restoreDOM: () => void;
    let links: NoteLinks;
    beforeEach(() => { restoreDOM = installDOM(); });
    afterEach(() => { links?.destroy(); restoreDOM(); });

    test("opens targets and shows unresolved or deleted targets with restore", async () => {
        const opened: Array<[string, number | null]> = [];
        const restored: string[] = [];
        let wasRestored = false;
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: async (target: string) => target === "missing" ? { status: "missing" }
                : target === "duplicate" ? { status: "ambiguous" }
                : target === "deleted" && !wasRestored ? { status: "deleted", id: "note_a", title: "Crow", block_id: "abc123", rev: 3 }
                : { status: "resolved", id: "note_a", title: "Crow", rev: 4, block_id: "abc123", paragraph: 2, text: "Crow sails" },
            restoreBlock: async (id: string, block: string) => { restored.push(`${id}:${block}`); wasRestored = true; return { rev: 4 }; },
        } as unknown as NotesApi;
        links = new NoteLinks(api, "note_b", (id, paragraph) => opened.push([id, paragraph]), () => {});
        document.body.append(links.followNotice, links.backlinks);
        links.follow("found");
        await settle();
        expect(opened).toEqual([["note_a", 2]]);
        links.follow("missing");
        await settle();
        expect(document.body.textContent).toContain("Missing link target");
        links.follow("duplicate");
        await settle();
        expect(document.body.textContent).toContain("Several notes share the title");
        links.follow("deleted");
        await settle();
        expect(document.body.textContent).toContain("Deleted in rev 3");
        const button = Array.from(document.body.querySelectorAll("button")).find(item => item.textContent === "Restore");
        button!.click();
        await settle();
        expect(restored).toEqual(["note_a:abc123"]);
        expect(opened.at(-1)).toEqual(["note_a", 2]);
    });

    test("imported deletions have no restore and refresh on target polls", async () => {
        let rev = 1;
        let resolved = false;
        let requests = 0;
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: async () => {
                requests++;
                return resolved
                    ? { status: "resolved", id: "target", title: "Crow", rev, block_id: "abc123", paragraph: 0, text: "Restored elsewhere" }
                    : { status: "deleted", id: "target", title: "Crow", block_id: "abc123", rev: null };
            },
            head: async () => ({ rev, title: "Crow", image_version: 0, conflict_version: "0" }),
        } as unknown as NotesApi;
        links = new NoteLinks(api, "source", () => {}, () => {});
        document.body.append(links.followNotice, links.backlinks);
        links.follow("Crow#^abc123");
        const embed = links.embed("Crow#^abc123");
        document.body.append(embed);
        await settle();
        expect(embed.textContent).toBe("Deleted.");
        expect(document.body.textContent).not.toContain("rev null");
        expect(document.body.querySelectorAll("button")).toHaveLength(0);
        await links.pollTarget();
        await settle();
        expect(requests).toBe(3);
        await links.pollTarget();
        await settle();
        expect(requests).toBe(3);
        rev = 2;
        resolved = true;
        await links.pollTarget();
        await settle();
        expect(embed.textContent).toContain("Restored elsewhere");
    });

    test("bounds pending embed requests and skips detached widgets", async () => {
        const finish: Array<() => void> = [];
        let requests = 0;
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: () => {
                requests++;
                return new Promise(resolve => finish.push(() => resolve({ status: "missing" })));
            },
        } as unknown as NotesApi;
        links = new NoteLinks(api, "note_a", () => {}, () => {});
        links.embed("detached");
        await settle();
        expect(requests).toBe(0);
        const embeds = Array.from({ length: 55 }, () => links.embed("Crow"));
        document.body.append(...embeds);
        await settle();
        expect(requests).toBe(1);
        expect(embeds[50]!.textContent).toBe("Too many open embeds.");
        for (const resolve of finish) resolve();
        await settle();
    });

    test("reuses a resolution across decoration rebuilds and refreshes on revisions", async () => {
        let requests = 0;
        let rev = 1;
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: async () => {
                requests++;
                return { status: "resolved", id: "target", title: "Crow", rev, block_id: null, paragraph: 0, text: `Revision ${rev}` };
            },
            head: async () => ({ rev, title: "Crow", image_version: 0, conflict_version: "0" }),
        } as unknown as NotesApi;
        links = new NoteLinks(api, "source", () => {}, () => {});
        const first = links.embed("Crow");
        document.body.append(first);
        await settle();
        first.remove();
        const rebuilt = links.embed("Crow");
        document.body.append(rebuilt);
        await settle();
        expect(requests).toBe(1);
        expect(rebuilt.textContent).toContain("Revision 1");
        await links.pollTarget();
        expect(requests).toBe(1);
        rev = 2;
        await links.pollTarget();
        await settle();
        expect(requests).toBe(2);
        expect(rebuilt.textContent).toContain("Revision 2");
        rev = 3;
        links.refreshEmbeds();
        await settle();
        expect(requests).toBe(3);
        expect(rebuilt.textContent).toContain("Revision 3");
    });

    test("retains active resolutions when old cache entries fill the cache", async () => {
        const requests = new Map<string, number>();
        const api = {
            backlinks: async () => ({ backlinks: [], next_cursor: null }),
            resolveLink: async (target: string) => {
                requests.set(target, (requests.get(target) ?? 0) + 1);
                return { status: "missing" };
            },
        } as unknown as NotesApi;
        links = new NoteLinks(api, "source", () => {}, () => {});
        for (let i = 0; i < 50; i++) {
            const element = links.embed(`old${i}`);
            document.body.append(element);
            await settle();
            element.remove();
        }
        const active = links.embed("old0");
        document.body.append(active);
        await settle();
        const other = links.embed("new");
        document.body.append(other);
        await settle();
        active.remove();
        const rebuilt = links.embed("old0");
        document.body.append(rebuilt);
        await settle();
        expect(requests.get("old0")).toBe(1);
    });

    test("coalesces backlink refreshes while a request is pending", async () => {
        const pending: Array<(page: { backlinks: Array<{ id: string; title: string; text: string; paragraph: number; rev: number; block_id: string | null; updated_at: number }>; next_cursor: null }) => void> = [];
        const api = {
            backlinks: () => new Promise(resolve => pending.push(resolve)),
        } as unknown as NotesApi;
        links = new NoteLinks(api, "note_a", () => {}, () => {});
        document.body.append(links.backlinks);
        links.refreshBacklinks();
        links.refreshBacklinks();
        expect(pending).toHaveLength(1);
        pending[0]!({ backlinks: [{ id: "note_old", title: "Old", text: "Old", paragraph: 0, rev: 1, block_id: null, updated_at: 1 }], next_cursor: null });
        await settle();
        expect(pending).toHaveLength(2);
        expect(links.backlinks.textContent).not.toContain("Old");
        pending[1]!({ backlinks: [{ id: "note_new", title: "New", text: "New", paragraph: 0, rev: 1, block_id: null, updated_at: 2 }], next_cursor: null });
        await settle();
        expect(links.backlinks.textContent).toContain("New");
    });

    test("renders read-only embeds, missing placeholders and paged backlinks", async () => {
        const calls: unknown[] = [];
        const cursor = { updated_at: 4, id: "note_b", paragraph: 1 };
        const api = {
            backlinks: async (_id: string, current: unknown) => {
                calls.push(current);
                return current === null
                    ? { backlinks: [{ id: "note_b", title: "Crow", text: "First link", paragraph: 1, rev: 1, block_id: null, updated_at: 4 }], next_cursor: cursor }
                    : { backlinks: [{ id: "note_c", title: "Raven", text: "Next link", paragraph: 2, rev: 1, block_id: null, updated_at: 3 }], next_cursor: null };
            },
            resolveLink: async (target: string) => target === "missing" ? { status: "missing" }
                : { status: "resolved", id: "note_a", title: "Crow", rev: 1, block_id: null, paragraph: 0, text: "Sails north" },
        } as unknown as NotesApi;
        links = new NoteLinks(api, "note_a", () => {}, () => {});
        const embed = links.embed("found");
        const missing = links.embed("missing");
        document.body.append(links.backlinks, embed, missing);
        await settle();
        expect(embed.textContent).toContain("Sails north");
        expect(embed.querySelector(".cm-content")?.getAttribute("contenteditable")).toBe("false");
        expect(missing.textContent).toContain("Missing link target");
        expect(links.backlinks.textContent).toContain("First link");
        Array.from(links.backlinks.querySelectorAll("button")).find(item => item.textContent === "Next page")!.click();
        await settle();
        expect(calls).toEqual([null, cursor]);
        expect(links.backlinks.textContent).toContain("Next link");
        expect(links.backlinks.textContent).not.toContain("First link");
    });
});

test("@core invalidated and disposed link requests are cancelled", async () => {
    const restoreDOM = installDOM();
    const originalFetch = globalThis.fetch;
    const errors: string[] = [];
    let pending = 0;
    let peak = 0;
    globalThis.fetch = ((_input, init) => new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) throw new Error("Expected a request signal");
        pending++;
        peak = Math.max(peak, pending);
        const abort = () => {
            pending--;
            reject(new DOMException("Request cancelled", "AbortError"));
        };
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
    })) as typeof fetch;
    const links = new NoteLinks(new NotesApi("/notes/"), "source", () => {}, error => errors.push(error));
    try {
        const embed = links.embed("Crow");
        document.body.append(embed);
        await settle();
        for (let index = 0; index < 100; index++) {
            links.refreshEmbeds();
            links.follow(`Target ${index}`);
        }
        expect(pending).toBe(3);
        expect(peak).toBe(3);
        for (let index = 0; index < 65; index++) {
            const detached = links.embed(`Detached ${index}`);
            document.body.append(detached);
            await settle();
            detached.remove();
        }
        expect(pending).toBe(52);
        expect(peak).toBe(52);
        links.destroy();
        links.follow("after disposal");
        links.refreshEmbeds();
        await settle();
        expect(pending).toBe(0);
        expect(errors).toEqual([]);
    } finally {
        links.destroy();
        globalThis.fetch = originalFetch;
        restoreDOM();
    }
});

test("@core destroying links cancels a pending target check", async () => {
    const restoreDOM = installDOM();
    const originalFetch = globalThis.fetch;
    const errors: string[] = [];
    let pending = 0;
    globalThis.fetch = ((input, init) => {
        if (String(input).endsWith("/backlinks")) return Promise.resolve(Response.json({ backlinks: [], next_cursor: null }));
        if (String(input).endsWith("/resolve-link")) return Promise.resolve(Response.json({ status: "resolved", id: "crow", title: "Crow", rev: 1, block_id: null, paragraph: 0, text: "text" }));
        return new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal;
            if (!signal) throw new Error("Expected a request signal");
            pending++;
            const abort = () => {
                pending--;
                reject(new DOMException("Request cancelled", "AbortError"));
            };
            if (signal.aborted) abort();
            else signal.addEventListener("abort", abort, { once: true });
        });
    }) as typeof fetch;
    const links = new NoteLinks(new NotesApi("/notes/"), "source", () => {}, error => errors.push(error));
    try {
        const embed = links.embed("Crow");
        document.body.append(embed);
        await settle();
        expect(errors).toEqual([]);
        const polling = links.pollTarget();
        expect(pending).toBe(1);
        links.destroy();
        await polling;
        expect(pending).toBe(0);
    } finally {
        links.destroy();
        globalThis.fetch = originalFetch;
        restoreDOM();
    }
});

test("target invalidation also replaces an in-flight resolution", async () => {
    const restoreDOM = installDOM();
    const pending: Array<(value: LinkResolution) => void> = [];
    const api = { backlinks: async () => ({ backlinks: [], next_cursor: null }), resolveLink: () => new Promise(resolve => pending.push(resolve)) } as unknown as NotesApi;
    const links = new NoteLinks(api, "source", () => {}, () => {});
    try {
        const embed = links.embed("Crow");
        document.body.append(embed);
        await settle();
        links.refreshEmbeds("target");
        expect(pending).toHaveLength(2);
        pending[1]!({ status: "resolved", id: "target", title: "Crow", rev: 2, block_id: null, paragraph: 0, text: "Fresh" });
        await settle();
        pending[0]!({ status: "resolved", id: "target", title: "Crow", rev: 1, block_id: null, paragraph: 0, text: "Stale" });
        await settle();
        expect(embed.textContent).toContain("Fresh");
        expect(embed.textContent).not.toContain("Stale");
    } finally { links.destroy(); restoreDOM(); }
});

test("invalidating an in-flight embed never renders its stale result", async () => {
    const restoreDOM = installDOM();
    const pending: Array<(value: LinkResolution) => void> = [];
    const api = { backlinks: async () => ({ backlinks: [], next_cursor: null }), resolveLink: () => new Promise(resolve => pending.push(resolve)) } as unknown as NotesApi;
    const links = new NoteLinks(api, "source", () => {}, () => {});
    try {
        const embed = links.embed("Crow");
        document.body.append(embed);
        await settle();
        links.refreshEmbeds();
        expect(pending).toHaveLength(2);
        pending[1]!({ status: "resolved", id: "target", title: "Crow", rev: 2, block_id: null, paragraph: 0, text: "Fresh" });
        await settle();
        pending[0]!({ status: "resolved", id: "target", title: "Crow", rev: 1, block_id: null, paragraph: 0, text: "Stale" });
        await settle();
        expect(embed.textContent).toContain("Fresh");
        expect(embed.textContent).not.toContain("Stale");
    } finally { links.destroy(); restoreDOM(); }
});
