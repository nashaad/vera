import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { PageLinksProvider } from "../pagepane/PageLinks.tsx";
import { readServedPagesWithRetry } from "../pagepane/usePageServerPanes.ts";
import type { ServedPagesAnswer } from "../protocol/bridge.ts";
import { WorkbenchContext, type WorkbenchApi } from "../workbench/context.tsx";
import { PageFrame } from "./PageFrame.tsx";

function renderPage(pageServer: ServedPagesAnswer | undefined, pageServerFailure: string | undefined): string {
    return renderToStaticMarkup(
        <WorkbenchContext.Provider value={{} as WorkbenchApi}>
            <PageLinksProvider pageServer={pageServer} pageServerFailure={pageServerFailure}>
                <PageFrame path="/usage" />
            </PageLinksProvider>
        </WorkbenchContext.Provider>,
    );
}

test("page frame distinguishes waiting, failed and loaded page server states", () => {
    const waiting = renderPage(undefined, undefined);
    expect(waiting).toContain("Opening…");
    const failed = renderPage(undefined, "Run bun run pack:web.");
    expect(failed).toContain("This page can&#x27;t open");
    expect(failed).toContain("Run bun run pack:web.");
    expect(failed).not.toContain("Opening");
    const loaded = renderPage({ ok: true, url: "http://127.0.0.1:8372/", pages: [{ label: "Usage", path: "/usage" }] }, undefined);
    expect(loaded).toContain('src="http://127.0.0.1:8372/usage"');
    expect(loaded).not.toContain("not available");
    expect(loaded).not.toContain("Opening");
});

test("a successful retry never shows the initial page server failure", async () => {
    const loaded: ServedPagesAnswer = { ok: true, url: "http://127.0.0.1:8372/", pages: [{ label: "Usage", path: "/usage" }] };
    let attempts = 0;
    const screens = [renderPage(undefined, undefined)];
    await new Promise<void>((resolve) => {
        readServedPagesWithRetry(
            async () => ++attempts === 1 ? { ok: false, reason: "Not ready" } : loaded,
            (result) => {
                screens.push(result.ok ? renderPage(result, undefined) : renderPage(undefined, result.reason));
                resolve();
            },
            [0],
        );
    });
    expect(attempts).toBe(2);
    expect(screens.every((screen) => !screen.includes("not available"))).toBe(true);
    expect(screens[0]).toContain("Opening");
    expect(screens[1]).toContain('src="http://127.0.0.1:8372/usage"');
});
