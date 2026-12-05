import { expect, test } from "bun:test";
import { setupDesktopPageContext } from "../../clients/annex/desktop-page-context.ts";
import { parseExtensionPages } from "../../clients/desktop/src/annex-requests.ts";
import type { VeraAnnexPageTarget } from "../../src/sdk/annex-page-open.ts";

test("@core the desktop decoder accepts its longest page identity and rejects longer extensions", () => {
    const page = { extensionId: "a".repeat(200), pageId: "p".repeat(32), label: "Crow", href: `/x/${"a".repeat(200)}/${"p".repeat(32)}` };
    expect(parseExtensionPages([page])).toEqual([{ extensionId: page.extensionId, pageId: page.pageId, label: page.label, path: page.href }]);
    expect(parseExtensionPages([{ ...page, extensionId: "a".repeat(201) }])).toBeUndefined();
});

test("@core area wire iframe open preserves valid preferences and rejects invalid", async () => {
    const posts: Record<string, unknown>[] = [];
    let listener: ((event: MessageEvent) => void) | undefined;
    const parent = { postMessage: (data: Record<string, unknown>) => posts.push(data) };
    const window = {
        parent,
        addEventListener: (name: string, callback: (event: MessageEvent) => void) => { if (name === "message") listener = callback; },
        removeEventListener: () => {},
    } as unknown as Window;
    const send = (data: Record<string, unknown>) => listener?.({ source: parent, origin: "file://", data: { channel: "vera-pane-context-v1", ...data } } as unknown as MessageEvent);
    const context = setupDesktopPageContext(window);
    try {
        send({ kind: "hello", token: "token" });
        for (const area of [undefined, "center", "rightPane"] as const) {
            const target = { extensionId: "vera.notes", pageId: "editor", query: { note: "crow" }, ...(area === undefined ? {} : { preferredArea: area }) };
            const result = context.desktop.openPage(target);
            const sent = posts.at(-1)!;
            expect(sent).toMatchObject({ kind: "open", token: "token", ...target });
            if (area === undefined) expect("preferredArea" in sent).toBe(false);
            send({ kind: "open-result", token: "token", id: sent.id, opened: true });
            expect(await result).toBe(true);
        }
        for (const area of [null, "leftPane", "", true, 1, {}]) {
            const count = posts.length;
            expect(await context.desktop.openPage({ extensionId: "vera.notes", pageId: "editor", preferredArea: area } as VeraAnnexPageTarget)).toBe(false);
            expect(posts.length).toBe(count);
        }
    } finally {
        context.dispose();
    }
});
