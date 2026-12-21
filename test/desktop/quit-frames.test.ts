import { expect, test } from "bun:test";
import { extensionFrameId, quitFrames, requestFrameOwner, restoreQuitFrames } from "../../clients/desktop/src/quit-frames.ts";

interface FrameFixture {
    detached: boolean;
    url: string;
    processId: number;
    routingId: number;
    parent: FrameFixture | null;
    scripts: string[];
    executeJavaScript(script: string): Promise<void>;
}

function frame(url: string, parent: FrameFixture | null = null): FrameFixture {
    return {
        detached: false, url, parent, processId: 7, routingId: 9, scripts: [],
        async executeJavaScript(script) { this.scripts.push(script); },
    };
}

test("@core only extension pages on the page server origin join the quit barrier", async () => {
    const root = frame("file:///app/index.html");
    const page = frame("http://127.0.0.1:1234/x/notes/notes?view=1", root);
    const builtin = frame("http://127.0.0.1:1234/usage", root);
    const other = frame("http://127.0.0.1:4321/x/notes/notes", root);
    const detached = frame("http://127.0.0.1:1234/x/notes/notes", root);
    detached.detached = true;
    const contents = {
        isDestroyed: () => false,
        mainFrame: { framesInSubtree: [root, page, builtin, other, detached] },
    };
    const selected = quitFrames(contents, "http://127.0.0.1:1234");
    expect(selected.map(value => value.id)).toEqual(["7:9"]);
    await selected[0]!.notify();
    expect(page.scripts[0]).toContain("pagehide");
    expect(page.scripts[0]).toContain("Promise.allSettled");
    restoreQuitFrames(contents, "http://127.0.0.1:1234");
    await Promise.resolve();
    expect(page.scripts[1]).toContain("pageshow");
    expect(builtin.scripts).toEqual([]);
    expect(other.scripts).toEqual([]);
});

test("@core a request retains its extension-frame owner through descendants", () => {
    const root = frame("file:///app/index.html");
    const page = frame("http://127.0.0.1:1234/x/notes/notes", root);
    const child = frame("http://127.0.0.1:1234/asset", page);
    expect(extensionFrameId(page, "http://127.0.0.1:1234")).toBe("7:9");
    expect(requestFrameOwner(child, "http://127.0.0.1:1234")).toBe("7:9");
    expect(requestFrameOwner(root, "http://127.0.0.1:1234")).toBeNull();
    expect(requestFrameOwner(null, "http://127.0.0.1:1234")).toBeUndefined();
});
