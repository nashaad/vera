import { expect, test } from "bun:test";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { NotesApi } from "../../../extensions/notes/browser/api.ts";
import { TabDocument } from "../../../extensions/notes/browser/tab-document.ts";
import { NotesStore } from "../../../extensions/notes/store.ts";
import { installDOM } from "../../dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";
import { NOTES_SELECTION_CHANNEL } from "../../../extensions/notes/desktop-placement.ts";

async function waitFor(check: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

async function fixture(run: (options: {
    openPage(): { root: HTMLElement; desktop: FakeDesktop; stop(): void };
    first: string;
    second: string;
    delayHead(id: string): { started: Promise<void>; release(): void };
    failHead(id: string, status: number): void;
    headReads(id: string): number;
}) => Promise<void>): Promise<void> {
    const restore = installDOM();
    window.name = "pane-context-test-notes-center";
    const originalFetch = globalThis.fetch;
    const store = NotesStore.open(":memory:");
    const first = store.create({ title: "Crow's chart", text: "Sail toward the harbor.", author: "person" }).id;
    const second = store.create({ title: "Crow's log", text: "The treasure is aboard.", author: "person" }).id;
    const stops: Array<() => void> = [];
    const headCounts = new Map<string, number>();
    let delayed: { id: string; start(): void; wait: Promise<void> } | undefined;
    let failure: { id: string; status: number } | undefined;
    const delayHead = (id: string) => {
        let start!: () => void;
        let release!: () => void;
        const started = new Promise<void>(resolve => { start = resolve; });
        const wait = new Promise<void>(resolve => { release = resolve; });
        delayed = { id, start, wait };
        return { started, release };
    };
    const failHead = (id: string, status: number) => { failure = { id, status }; };
    const headReads = (id: string) => headCounts.get(id) ?? 0;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const route = String(input).split("/").pop();
        const body = init?.body ? JSON.parse(String(init.body)) as { id?: string } : {};
        if (route === "library") return Response.json([]);
        if (route === "discover") return Response.json({ notes: [
            { id: first, title: "Crow's chart", updatedAt: 2 },
            { id: second, title: "Crow's log", updatedAt: 1 },
        ], nextOffset: null, sort: "relevance" });
        if (route === "head") {
            headCounts.set(body.id!, headReads(body.id!) + 1);
            if (delayed && delayed.id === body.id) {
                const pending = delayed;
                delayed = undefined;
                pending.start();
                await pending.wait;
            }
            if (failure && failure.id === body.id) {
                const status = failure.status;
                failure = undefined;
                return Response.json({}, { status });
            }
            const note = store.read(body.id!);
            return note ? Response.json(store.headState(note.id)) : Response.json({}, { status: 404 });
        }
        if (route === "read") {
            const note = store.read(body.id!);
            return note ? Response.json({ rev: note.headRev, title: note.title, text: note.text }) : Response.json({}, { status: 404 });
        }
        if (route === "conflicts") return Response.json(store.conflicts(body.id!, { state: "open" }));
        throw new Error(`Unexpected route ${route}`);
    }) as typeof fetch;
    const openPage = () => {
        const root = document.createElement("div");
        document.body.append(root);
        const desktop = new FakeDesktop();
        const unmount = mount(root, { api: "http://localhost/notes/", desktop });
        let mounted = true;
        const stop = () => {
            if (!mounted) return;
            mounted = false;
            unmount();
            root.remove();
        };
        stops.push(stop);
        return { root, desktop, stop };
    };
    try {
        await run({ openPage, first, second, delayHead, failHead, headReads });
    } finally {
        for (const stop of stops) stop();
        await new Promise(resolve => setTimeout(resolve, 0));
        globalThis.fetch = originalFetch;
        store.close();
        restore();
    }
}

function editorId(root: HTMLElement): string | null {
    const frame = root.querySelector<HTMLIFrameElement>("iframe.notes-tab-editor");
    return frame ? new URL(frame.src).searchParams.get("note") : null;
}

function deliverStoredNote(id: string | null): void {
    window.dispatchEvent(new window.MessageEvent("message", {
        source: window.parent,
        origin: "file://",
        data: { channel: NOTES_SELECTION_CHANNEL, frame: window.name, kind: "restored", id },
    }));
}

test("@core a restarted Notes page restores the desktop's saved selection", async () => {
    await fixture(async ({ openPage, first }) => {
        const page = openPage();
        deliverStoredNote(first);
        await waitFor(() => editorId(page.root) === first);
        expect((await new TabDocument(new NotesApi("http://localhost/notes/"), first).read()).text)
            .toBe("Sail toward the harbor.");
    });
});

for (const choice of ["click", "deep link", "close"] as const) {
    test(`@core ${choice} wins over a delayed desktop restart selection`, async () => {
        await fixture(async ({ openPage, first, second }) => {
            const page = openPage();
            if (choice === "click") {
                await waitFor(() => page.root.querySelectorAll(".notes-row").length === 2);
                page.root.querySelectorAll<HTMLButtonElement>(".notes-row")[1]!.click();
                await waitFor(() => editorId(page.root) === second);
            } else if (choice === "deep link") {
                expect(await page.desktop.openHandler!({ note: second }, { history: false })).toBe(true);
            } else {
                expect(await page.desktop.closeTabHandler!()).toBe(false);
            }
            deliverStoredNote(first);
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(editorId(page.root)).toBe(choice === "close" ? null : second);
        });
    });
}

for (const status of [404, 503]) {
    test(`@core a restarted ${status} selection ${status === 404 ? "clears" : "allows a retry"}`, async () => {
        await fixture(async ({ openPage, first, failHead, headReads }) => {
            failHead(first, status);
            let page = openPage();
            deliverStoredNote(first);
            await waitFor(() => headReads(first) === 1);
            await new Promise(resolve => setTimeout(resolve, 20));
            page.stop();
            page = openPage();
            if (status === 404) {
                await new Promise(resolve => setTimeout(resolve, 20));
                expect(editorId(page.root)).toBeNull();
                expect(headReads(first)).toBe(1);
            } else {
                await waitFor(() => editorId(page.root) === first);
                expect(headReads(first)).toBe(2);
            }
        });
    });
}

test("@core returning to a recreated Notes page reopens the active note and its stored content", async () => {
    await fixture(async ({ openPage, first, second }) => {
        const page = openPage();
        expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        expect(await page.desktop.openHandler!({ note: second }, { history: false })).toBe(true);
        expect(editorId(page.root)).toBe(second);
        page.stop();
        const returned = openPage();
        await waitFor(() => editorId(returned.root) === second);
        expect(returned.root.querySelector('.notes-tab[aria-selected="true"] .notes-tab-title')?.textContent).toBe("Crow's log");
        expect((await new TabDocument(new NotesApi("http://localhost/notes/"), editorId(returned.root)!).read()).text)
            .toBe("The treasure is aboard.");
        expect(returned.root.querySelectorAll("iframe.notes-tab-editor")).toHaveLength(1);
        expect(Array.from(returned.root.querySelectorAll(".notes-tab-title"), item => item.textContent))
            .toEqual(["Crow's chart", "Crow's log"]);
    });
});

test("@core center and right Notes frames do not share their active selection", async () => {
    await fixture(async ({ openPage, first, second }) => {
        let center = openPage();
        expect(await center.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        center.stop();

        window.name = "pane-context-other-notes-pane";
        let right = openPage();
        expect(editorId(right.root)).toBeNull();
        expect(await right.desktop.openHandler!({ note: second }, { history: false })).toBe(true);
        right.stop();
        right = openPage();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(editorId(right.root)).toBeNull();
        right.stop();

        window.name = "pane-context-new-notes-center";
        center = openPage();
        await waitFor(() => editorId(center.root) === first);
        expect((await new TabDocument(new NotesApi("http://localhost/notes/"), first).read()).text)
            .toBe("Sail toward the harbor.");
    });
});

test("@core separate desktop windows keep separate Notes selections", async () => {
    await fixture(async ({ openPage, first, second }) => {
        const firstStorage = window.sessionStorage;
        const values = new Map<string, string>();
        const otherStorage = {
            getItem: (key: string) => values.get(key) ?? null,
            setItem: (key: string, value: string) => { values.set(key, value); },
            removeItem: (key: string) => { values.delete(key); },
        };
        try {
            let page = openPage();
            expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
            page.stop();
            Object.defineProperty(window, "sessionStorage", { configurable: true, value: otherStorage });
            page = openPage();
            expect(editorId(page.root)).toBeNull();
            expect(await page.desktop.openHandler!({ note: second }, { history: false })).toBe(true);
            page.stop();
            Object.defineProperty(window, "sessionStorage", { configurable: true, value: firstStorage });
            page = openPage();
            await waitFor(() => editorId(page.root) === first);
            page.stop();
            Object.defineProperty(window, "sessionStorage", { configurable: true, value: otherStorage });
            page = openPage();
            await waitFor(() => editorId(page.root) === second);
        } finally {
            Object.defineProperty(window, "sessionStorage", { configurable: true, value: firstStorage });
        }
    });
});

function moveNotesFrame(frame: string, center: boolean): void {
    const original = frame === "pane-context-test" ? "center" : "pane";
    window.name = `${frame}-notes-${original}`;
    window.dispatchEvent(new window.MessageEvent("message", {
        source: window.parent,
        origin: "file://",
        data: { channel: "vera-notes-placement-v1", frame: window.name, center },
    }));
}

test("@core a right Notes page moved to center becomes the returning selection", async () => {
    await fixture(async ({ openPage, first, second }) => {
        let page = openPage();
        expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        page.stop();
        window.name = "pane-context-other-notes-pane";
        page = openPage();
        expect(await page.desktop.openHandler!({ note: second }, { history: false })).toBe(true);
        moveNotesFrame("pane-context-other", true);
        page.stop();
        window.name = "pane-context-new-notes-center";
        page = openPage();
        await waitFor(() => editorId(page.root) === second);
    });
});

test("@core moving a center Notes page to the right clears only its saved selection", async () => {
    await fixture(async ({ openPage, first }) => {
        let page = openPage();
        expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        moveNotesFrame("pane-context-test", false);
        page.stop();
        window.name = "pane-context-new-notes-center";
        page = openPage();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(editorId(page.root)).toBeNull();
    });
});

test("@core a late move from center cannot clear the incoming center selection", async () => {
    await fixture(async ({ openPage, first, second }) => {
        const center = openPage();
        expect(await center.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        window.name = "pane-context-other-notes-pane";
        const right = openPage();
        expect(await right.desktop.openHandler!({ note: second }, { history: false })).toBe(true);
        moveNotesFrame("pane-context-other", true);
        moveNotesFrame("pane-context-test", false);
        center.stop();
        right.stop();
        window.name = "pane-context-new-notes-center";
        const returned = openPage();
        await waitFor(() => editorId(returned.root) === second);
    });
});

for (const incoming of ["note", "empty"] as const) {
    test(`@core a late pagehide cannot overwrite the incoming ${incoming} center`, async () => {
        await fixture(async ({ openPage, first, second }) => {
            window.name = "pane-context-other-notes-pane";
            const right = openPage();
            if (incoming === "note") expect(await right.desktop.openHandler!({ note: second }, { history: false })).toBe(true);
            window.name = "pane-context-test-notes-center";
            const center = openPage();
            expect(await center.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
            moveNotesFrame("pane-context-other", true);
            window.name = "pane-context-test-notes-center";
            window.dispatchEvent(new Event("pagehide"));
            center.stop();
            right.stop();
            window.name = "pane-context-new-notes-center";
            const returned = openPage();
            if (incoming === "note") await waitFor(() => editorId(returned.root) === second);
            else {
                await new Promise(resolve => setTimeout(resolve, 20));
                expect(editorId(returned.root)).toBeNull();
            }
        });
    });
}

test("@core pagehide from an unrecognized frame cannot overwrite the saved selection", async () => {
    await fixture(async ({ openPage, first, second }) => {
        const page = openPage();
        expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        window.sessionStorage.setItem("vera.notes.active-note", JSON.stringify({ id: second, frame: "pane-context-test" }));
        window.name = "unrecognized";
        window.dispatchEvent(new Event("pagehide"));
        page.stop();
        window.name = "pane-context-new-notes-center";
        const returned = openPage();
        await waitFor(() => editorId(returned.root) === second);
    });
});

test("@core clicking the selected tab does not cancel a slow restore", async () => {
    await fixture(async ({ openPage, first, delayHead }) => {
        let page = openPage();
        expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        page.stop();
        const pending = delayHead(first);
        page = openPage();
        await pending.started;
        page.root.querySelector<HTMLElement>('.notes-tab[aria-selected="true"]')!.click();
        pending.release();
        await waitFor(() => editorId(page.root) === first);
    });
});

for (const action of ["Delete", "Backspace", "middle-click"] as const) {
    test(`@core ${action} on the lone empty tab does not cancel a slow restore`, async () => {
        await fixture(async ({ openPage, first, delayHead }) => {
            let page = openPage();
            expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
            page.stop();
            const pending = delayHead(first);
            page = openPage();
            await pending.started;
            const tab = page.root.querySelector<HTMLElement>('.notes-tab[aria-selected="true"]')!;
            if (action === "middle-click") tab.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
            else tab.dispatchEvent(new KeyboardEvent("keydown", { key: action, bubbles: true }));
            pending.release();
            await waitFor(() => editorId(page.root) === first);
        });
    });
}

for (const choice of ["click", "deep link"] as const) {
    test(`@core a newer ${choice} wins over a slow Notes restore`, async () => {
        await fixture(async ({ openPage, first, second, delayHead }) => {
            let page = openPage();
            expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
            page.stop();
            const pending = delayHead(first);
            page = openPage();
            await pending.started;
            if (choice === "click") {
                await waitFor(() => page.root.querySelectorAll(".notes-row").length === 2);
                page.root.querySelectorAll<HTMLButtonElement>(".notes-row")[1]!.click();
            } else {
                expect(await page.desktop.openHandler!({ note: second }, { history: false })).toBe(true);
            }
            await waitFor(() => editorId(page.root) === second);
            pending.release();
            await new Promise(resolve => setTimeout(resolve, 20));
            expect(editorId(page.root)).toBe(second);
            page.stop();
            page = openPage();
            await waitFor(() => editorId(page.root) === second);
        });
    });
}

for (const status of [404, 503]) {
    test(`@core a ${status} restore response ${status === 404 ? "clears" : "retains"} the selection`, async () => {
        await fixture(async ({ openPage, first, failHead, headReads }) => {
            let page = openPage();
            expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
            page.stop();
            failHead(first, status);
            const initialReads = headReads(first);
            page = openPage();
            await waitFor(() => headReads(first) === initialReads + 1);
            await new Promise(resolve => setTimeout(resolve, 20));
            const reads = headReads(first);
            window.dispatchEvent(new Event("pagehide"));
            page.stop();
            page = openPage();
            if (status === 404) {
                await new Promise(resolve => setTimeout(resolve, 20));
                expect(editorId(page.root)).toBeNull();
                expect(headReads(first)).toBe(reads);
            } else {
                await waitFor(() => editorId(page.root) === first);
                expect(headReads(first)).toBe(reads + 1);
            }
        });
    });
}

test("@core closing a note or selecting an empty tab does not reopen it on return", async () => {
    await fixture(async ({ openPage, first }) => {
        let page = openPage();
        expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        expect(await page.desktop.closeTabHandler!()).toBe(true);
        page.stop();
        page = openPage();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(editorId(page.root)).toBeNull();
        expect(page.root.querySelector(".notes-editor > .notes-home")).not.toBeNull();
        expect(await page.desktop.openHandler!({ note: first }, { history: false })).toBe(true);
        page.root.querySelector<HTMLButtonElement>(".notes-tab-add")!.click();
        await waitFor(() => editorId(page.root) === null);
        page.stop();
        page = openPage();
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(editorId(page.root)).toBeNull();
    });
});
