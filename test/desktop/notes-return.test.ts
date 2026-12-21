import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JSDOM } from "../dom.ts";

import { LayoutStore, layoutPath } from "../../clients/desktop/src/layout-store.ts";
import { defaultLayout } from "../../clients/ui/src/layout/model.ts";
import { forSave } from "../../clients/ui/src/layout/saved.ts";
import { pageKindId } from "../../clients/ui/src/pagepane/kinds.ts";
import { currentRoute } from "../../clients/ui/src/pages/routes.ts";
import { listenForNotesSelection } from "../../clients/ui/src/views/notes-return.ts";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";
import { NOTES_PAGE_PATH, NOTES_SELECTION_CHANNEL, NOTES_SESSION_CHANNEL } from "../../extensions/notes/desktop-placement.ts";

const KEY = "vera.desktop.notes.selection";
const ORIGIN = "http://127.0.0.1:3210";

function browser(durable?: Storage) {
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "https://desktop.test/" });
    const window = dom.window as unknown as Window;
    if (durable !== undefined) Object.defineProperty(window, "localStorage", { configurable: true, value: durable });
    const stops: Array<() => void> = [];
    function frame(name: string, initialCenter = true, origin = ORIGIN) {
        const element = window.document.createElement("iframe");
        window.document.body.append(element);
        const child = element.contentWindow!;
        let center = initialCenter;
        const replies: unknown[] = [];
        child.postMessage = (message: unknown) => { replies.push(message); };
        stops.push(listenForNotesSelection(window, element, name, origin, () => center));
        function send(kind: string, id?: unknown, options: { origin?: string; source?: Window; frame?: string } = {}) {
            const event = new dom.window.MessageEvent("message", {
                source: options.source ?? child,
                origin: options.origin ?? origin,
                data: { channel: NOTES_SELECTION_CHANNEL, frame: options.frame ?? name, kind, ...(id === undefined ? {} : { id }) },
            });
            window.dispatchEvent(event);
        }
        function sendSession(kind: string, state?: unknown, options: { origin?: string; source?: Window; frame?: string } = {}) {
            const event = new dom.window.MessageEvent("message", {
                source: options.source ?? child,
                origin: options.origin ?? origin,
                data: { channel: NOTES_SESSION_CHANNEL, frame: options.frame ?? name, kind, ...(state === undefined ? {} : { state }) },
            });
            window.dispatchEvent(event);
        }
        return { child, replies, send, sendSession, move(value: boolean) { center = value; } };
    }
    return { window, frame, close() { for (const stop of stops) stop(); dom.window.close(); } };
}

function saved(storage: Storage): unknown {
    const text = storage.getItem(KEY);
    return text === null ? null : JSON.parse(text);
}

test("@core the saved workbench restores its actual center without changing startup precedence", () => {
    const home = mkdtempSync(join(tmpdir(), "vera-notes-layout-"));
    try {
        const store = new LayoutStore(layoutPath(home));
        const session = { kind: "session", agentId: "crow-1", title: "Crow" } as const;
        const saveCenter = (path: string) => {
            const base = defaultLayout();
            const layout = { ...base, panes: { ...base.panes, center: { tabs: [{ id: "tab.1", container: pageKindId(path) }], active: "tab.1" } }, tabSeq: 1 };
            expect(store.save(forSave(layout, () => false))).toBe(true);
            return initialWorkbenchState(new LayoutStore(layoutPath(home)).load(), session);
        };
        expect(currentRoute(saveCenter(NOTES_PAGE_PATH).router)).toMatchObject({ kind: "extension", path: NOTES_PAGE_PATH });
        const other = "/x/vera.artifacts/artifacts";
        expect(currentRoute(saveCenter(other).router)).toMatchObject({ kind: "extension", path: other });
        expect(store.save(defaultLayout())).toBe(true);
        expect(currentRoute(initialWorkbenchState(store.load(), session).router)).toEqual(session);
        expect(new LayoutStore(layoutPath(join(home, "another"))).load()).toBeUndefined();
    } finally {
        rmSync(home, { recursive: true, force: true });
    }
});

test("@core desktop selection survives a new window and page server origin, and close survives another restart", () => {
    const first = browser();
    const next = browser(first.window.localStorage);
    const last = browser(first.window.localStorage);
    try {
        const original = first.frame("pane-context-first-notes-center");
        original.send("selection", "note-a");
        expect(saved(first.window.localStorage)).toEqual({ frame: "pane-context-first-notes-center", id: "note-a" });
        const reopened = next.frame("pane-context-next-notes-center", true, "http://127.0.0.1:9001");
        reopened.send("restore");
        expect(reopened.replies).toEqual([{ channel: NOTES_SELECTION_CHANNEL, frame: "pane-context-next-notes-center", kind: "restored", id: "note-a" }]);
        reopened.send("selection", "note-a");
        reopened.send("selection", null);
        expect(saved(first.window.localStorage)).toBeNull();
        const again = last.frame("pane-context-last-notes-center");
        again.send("restore");
        expect(again.replies).toEqual([{ channel: NOTES_SELECTION_CHANNEL, frame: "pane-context-last-notes-center", kind: "restored", id: null }]);
    } finally {
        last.close();
        next.close();
        first.close();
    }
});

test("@core desktop Notes frames accept only the current center, origin, source and bounded note ID", () => {
    const home = browser();
    try {
        const center = home.frame("pane-context-center-notes-center");
        const side = home.frame("pane-context-side-notes-pane", false);
        center.send("selection", "note-a");
        side.send("selection", "note-b");
        center.send("selection", "note-b", { origin: "http://127.0.0.1:9876" });
        center.send("selection", "note-b", { source: side.child });
        center.send("selection", "note-b", { frame: "other" });
        center.send("selection", "x".repeat(257));
        expect(saved(home.window.localStorage)).toEqual({ frame: "pane-context-center-notes-center", id: "note-a" });
        side.send("restore");
        expect(side.replies).toEqual([]);
        center.move(false);
        side.move(true);
        side.send("selection", "note-b");
        center.send("release");
        center.send("selection", "note-a");
        expect(saved(home.window.localStorage)).toEqual({ frame: "pane-context-side-notes-pane", id: "note-b" });
    } finally {
        home.close();
    }
});

test("@core windows keep their selections and cannot release another window's durable selection", () => {
    const first = browser();
    const second = browser(first.window.localStorage);
    const anotherHome = browser();
    try {
        const a = first.frame("pane-context-a-notes-center");
        const b = second.frame("pane-context-b-notes-center");
        const isolated = anotherHome.frame("pane-context-isolated-notes-center");
        a.send("selection", "note-a");
        b.send("selection", "note-b");
        isolated.send("restore");
        expect(isolated.replies[0]).toMatchObject({ id: null });
        const returned = first.frame("pane-context-return-notes-center");
        returned.send("restore");
        expect(returned.replies[0]).toMatchObject({ id: "note-a" });
        a.send("selection", null);
        expect(saved(first.window.localStorage)).toEqual({ frame: "pane-context-b-notes-center", id: "note-b" });
        a.move(false);
        a.send("release");
        expect(saved(first.window.localStorage)).toEqual({ frame: "pane-context-b-notes-center", id: "note-b" });
        const bReturned = second.frame("pane-context-b-return-notes-center");
        bReturned.send("restore");
        expect(bReturned.replies[0]).toMatchObject({ id: "note-b" });
        expect(saved(anotherHome.window.localStorage)).toBeNull();
    } finally {
        anotherHome.close();
        second.close();
        first.close();
    }
});

test("@core invalid saved desktop Notes records are ignored", () => {
    const home = browser();
    try {
        const page = home.frame("pane-context-page-notes-center");
        for (const record of ["not json", JSON.stringify({ frame: "x", id: "x".repeat(257) }), "x".repeat(1025)]) {
            home.window.localStorage.setItem(KEY, record);
            page.send("restore");
            expect(page.replies.at(-1)).toMatchObject({ id: null });
        }
    } finally {
        home.close();
    }
});


test("@core desktop Notes tabs and open folders survive a new window", () => {
    const first = browser();
    const next = browser(first.window.localStorage);
    try {
        const original = first.frame("pane-context-first-notes-center");
        const state = {
            tabs: [{ id: "note-a", title: "Harbor log" }, { id: "note-b", title: "Drift log" }],
            active: 1,
            folder: "folder-1",
            expanded: ["folder-1"],
            collapsed: [],
        };
        original.sendSession("state", state);
        expect(JSON.parse(first.window.localStorage.getItem("vera.desktop.notes.session")!)).toEqual({
            frame: "pane-context-first-notes-center",
            state,
        });
        const reopened = next.frame("pane-context-next-notes-center", true, "http://127.0.0.1:9001");
        reopened.sendSession("restore");
        expect(reopened.replies).toEqual([{
            channel: NOTES_SESSION_CHANNEL,
            frame: "pane-context-next-notes-center",
            kind: "restored",
            state,
        }]);
        const side = next.frame("pane-context-side-notes-pane", false);
        side.sendSession("state", { ...state, active: 0 });
        reopened.sendSession("state", state);
        reopened.move(false);
        reopened.sendSession("release");
        expect(next.window.localStorage.getItem("vera.desktop.notes.session")).toBeNull();
        const cleared = next.frame("pane-context-after-notes-center");
        cleared.sendSession("restore");
        expect(cleared.replies[0]).toMatchObject({ kind: "restored", state: null });
    } finally {
        next.close();
        first.close();
    }
});

test("@core desktop Notes session rejects invalid records and non-center state", () => {
    const home = browser();
    try {
        const center = home.frame("pane-context-center-notes-center");
        const side = home.frame("pane-context-side-notes-pane", false);
        side.sendSession("state", { tabs: [{ id: "note-a", title: "Harbor log" }], active: 0, folder: "", expanded: [], collapsed: [] });
        center.sendSession("state", { tabs: [], active: 0, folder: "", expanded: [], collapsed: [] });
        expect(home.window.localStorage.getItem("vera.desktop.notes.session")).toBeNull();
        for (const record of ["not json", JSON.stringify({ frame: "x", state: { tabs: [] } }), "x".repeat(33000)]) {
            home.window.localStorage.setItem("vera.desktop.notes.session", record);
            center.sendSession("restore");
            expect(center.replies.at(-1)).toMatchObject({ kind: "restored", state: null });
        }
    } finally {
        home.close();
    }
});
