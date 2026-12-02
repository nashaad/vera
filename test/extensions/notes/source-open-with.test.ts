import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mount } from "../../../extensions/notes/browser/main.ts";
import { readEditorPreference, writeEditorPreference } from "../../../extensions/notes/editor-preferences.ts";
import { installDOM } from "../../../packages/notes/test/dom.ts";
import { FakeDesktop } from "./page-desktop-fake.ts";

const NOTE_ID = "note_01ARZ3NDEKTSV4RRFFQ69G5FAV";
const SOURCE = { extensionId: "vera.notes-source", pageId: "source" };

async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 100; i++) {
        if (check()) return;
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error("Timed out waiting for Notes");
}

function click(root: HTMLElement, label: string): void {
    const button = Array.from(root.querySelectorAll("button")).find(item => item.textContent === label || item.querySelector(".notes-row-title")?.textContent === label);
    if (button === undefined) throw new Error(`Missing button ${label}`);
    button.click();
}

test("@core Markdown source is second and its default survives a page reload", async () => {
    const profile = mkdtempSync(join(tmpdir(), "notes-source-preference-"));
    const restore = installDOM();
    const originalWindow = globalThis.Window;
    const originalFetch = globalThis.fetch;
    globalThis.Window = window.Window;
    const desktop = new FakeDesktop();
    const targets: unknown[] = [];
    Object.assign(desktop, { openPage: async (target: unknown) => { targets.push(target); return true; } });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const name = new URL(String(input)).pathname.slice(1);
        if (name === "library") return Response.json([]);
        if (name === "discover") return Response.json({ notes: [{ id: NOTE_ID, title: "Chart", updatedAt: 1 }], nextOffset: null, sort: "relevance" });
        if (name === "read") return Response.json({ rev: 1, title: "Chart", text: "crow ^bird" });
        if (name === "conflicts") return Response.json({ conflicts: [], next_before: null });
        if (name === "editors") return Response.json({ pages: [
            { extensionId: "other.first", pageId: "edit", title: "First editor" },
            { ...SOURCE, title: "Markdown source" },
            { extensionId: "other.second", pageId: "edit", title: "Second editor" },
        ], nextOffset: null });
        if (name === "editor-default") {
            if (init?.method === "POST") writeEditorPreference(profile, JSON.parse(String(init.body)));
            return Response.json({ editor: readEditorPreference(profile) });
        }
        throw new Error(`Unexpected route ${name}`);
    }) as typeof fetch;
    const root = document.createElement("div");
    document.body.append(root);
    let stop = mount(root, { api: "http://localhost/", desktop });
    try {
        await waitFor(() => root.textContent?.includes("Chart") === true);
        click(root, "Chart");
        await waitFor(() => root.querySelector(".cm-editor") !== null && !root.querySelector<HTMLButtonElement>(".notes-editor-picker > button")?.disabled && root.textContent?.includes("Markdown source") === true);
        click(root, "Open with");
        expect(Array.from(root.querySelectorAll('[role="menuitemradio"]'), item => item.textContent)).toEqual([
            "Vera editor", "Markdown source", "First editor", "Second editor",
        ]);
        click(root, "Markdown source");
        await waitFor(() => targets.length === 1);
        expect(targets[0]).toEqual({ ...SOURCE, query: { note: NOTE_ID } });
        await waitFor(() => !root.querySelector<HTMLButtonElement>(".notes-editor-picker > button")?.disabled);
        click(root, "Open with");
        click(root, "Make this the default");
        await waitFor(() => readEditorPreference(profile)?.extensionId === SOURCE.extensionId);
        expect(JSON.parse(readFileSync(join(profile, "editor-preference.json"), "utf8"))).toEqual(SOURCE);
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        root.replaceChildren();
        stop = mount(root, { api: "http://localhost/", desktop });
        await waitFor(() => root.textContent?.includes("Chart") === true);
        click(root, "Chart");
        await waitFor(() => targets.length === 2);
        expect(targets[1]).toEqual(targets[0]);
    } finally {
        stop();
        await new Promise(resolve => setTimeout(resolve, 10));
        globalThis.fetch = originalFetch;
        globalThis.Window = originalWindow;
        restore();
        rmSync(profile, { recursive: true, force: true });
    }
});
