import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Window } from "happy-dom";
import { act } from "react";
import type { Root } from "react-dom/client";

import { ArcShellPage } from "../../clients/ui/src/pages/arc/ArcShellPage.tsx";
import { createArcSource } from "../../clients/ui/src/pages/arc/arc-source.ts";
import { ArcSourcesProvider } from "../../clients/ui/src/pages/arc/sources.tsx";
import { DEFAULT_ARC_HOME_SETTINGS, type ArcHomeSettings } from "../../clients/ui/src/protocol/arcHomeSettings.ts";
import type { ArcAssessResult, DesktopBridge, DesktopEvent } from "../../clients/ui/src/protocol/bridge.ts";
import type { NotesPreviewResult, NotesSearchNote, NotesSearchRequest, NotesSearchResult } from "../../clients/ui/src/protocol/palette-sources.ts";
import { resetAssessmentForTests } from "../../clients/ui/src/pages/arc/home/use-assessment.ts";
import { ViewEnvContext } from "../../clients/ui/src/views/env.tsx";
import { openArcStore, runArcOperation, type ArcOperationPorts } from "../../packages/arc/src/index.ts";
import { editorGlobals } from "./editor-dom.ts";
import { report, sources } from "./arc-home-fixtures.ts";

interface PageContext {
    readonly store: ReturnType<typeof openArcStore>;
    readonly window: Window;
    readonly saved: ArcHomeSettings[];
    readonly assessments: Array<{ resolve(result: ArcAssessResult): void }>;
    readonly assessedWith: string[][];
    readonly searches: NotesSearchRequest[];
    readonly previews: string[];
    readonly notes: NotesFake;
    readonly state: { savedHome: ArcHomeSettings };
    render(): Promise<void>;
    settle(): Promise<void>;
}

// The notes the fake Notes answers with. Tests replace its methods to script an answer.
interface NotesFake {
    search(request: NotesSearchRequest): Promise<NotesSearchResult>;
    preview(id: string): Promise<NotesPreviewResult>;
}

const LIBRARY: readonly NotesSearchNote[] = [
    { id: "notes/alpha.md", title: "Alpha plan", snippet: "", path: "notes/alpha.md", updatedAt: 3 },
    { id: "notes/beta.md", title: "Beta review", snippet: "", path: "notes/beta.md", updatedAt: 2 },
    { id: "notes/gamma.md", title: "Gamma log", snippet: "", path: "notes/gamma.md", updatedAt: 1 },
];

function libraryNotes(query: string): NotesSearchNote[] {
    return LIBRARY.filter((note) => note.title.toLowerCase().includes(query.toLowerCase()));
}

function defaultNotes(): NotesFake {
    return {
        search: async (request) => ({ ok: true, notes: libraryNotes(request.query), nextOffset: undefined }),
        preview: async (id) => {
            const note = LIBRARY.find((item) => item.id === id);
            if (!note) return { ok: false, reason: "The note is gone." };
            return { ok: true, title: note.title, text: `Text of ${note.title}` };
        },
    };
}

let cleanup: (() => Promise<void>) | undefined;

afterEach(async () => {
    await cleanup?.();
    cleanup = undefined;
    resetAssessmentForTests();
});

async function setup(options: { savedHome?: ArcHomeSettings } = {}): Promise<PageContext> {
    const dir = mkdtempSync(join(tmpdir(), "arc-home-configure-"));
    const store = openArcStore({ path: join(dir, "store.sqlite"), account: "crow", place: "ship" });
    store.saveHealthReport(report({ sources: sources({ eventSequence: store.getEventTail().sequence }) }));
    const ports: ArcOperationPorts = { store: () => store, identity: () => ({ account: "crow", place: "ship" }) };
    const state = { savedHome: options.savedHome ?? DEFAULT_ARC_HOME_SETTINGS };
    const saved: ArcHomeSettings[] = [];
    const assessments: PageContext["assessments"] = [];
    const assessedWith: string[][] = [];
    const searches: NotesSearchRequest[] = [];
    const previews: string[] = [];
    const notes = defaultNotes();

    const arc = (async (name: string, params: unknown) => {
        const result = runArcOperation(ports, name, params);
        if (name === "get_health") return { ok: true, result: { ...(result as object), assessor: { provider: "prov", model: "model-x", contextWindow: null } } };
        return { ok: true, result };
    }) as DesktopBridge["arc"];

    const window = new Window({ url: "https://example.test/" });
    const globals: Record<string, unknown> = {
        ...editorGlobals(window), window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event, CustomEvent: window.CustomEvent,
        KeyboardEvent: window.KeyboardEvent, MouseEvent: window.MouseEvent, IS_REACT_ACT_ENVIRONMENT: true,
        requestAnimationFrame: window.requestAnimationFrame.bind(window),
        cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
        getComputedStyle: window.getComputedStyle.bind(window),
        IntersectionObserver: undefined, ResizeObserver: undefined,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const bridge = {
        arc,
        getWindowShown: () => true,
        onEvent: (_listener: (event: DesktopEvent) => void) => () => {},
        loadArcHomeSettings: async () => state.savedHome,
        saveArcHomeSettings: (next: ArcHomeSettings) => {
            saved.push(next);
            state.savedHome = next;
        },
        assessArc: (noteIds: readonly string[]) => {
            assessedWith.push([...noteIds]);
            return new Promise<ArcAssessResult>((resolve) => assessments.push({ resolve }));
        },
        cancelArcAssessment: () => {},
        searchNotes: (request: NotesSearchRequest) => {
            searches.push(request);
            return notes.search(request);
        },
        previewNote: (id: string) => {
            previews.push(id);
            return notes.preview(id);
        },
    };
    Object.defineProperty(window, "veraDesktop", { value: bridge });
    const pristineRect = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, "getBoundingClientRect");
    window.HTMLElement.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, top: 0, right: 1000, bottom: 500, width: 1000, height: 500, toJSON: () => ({}) });

    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root: Root = createRoot(container as unknown as HTMLElement);
    const source = createArcSource({ arc });
    const settle = async () => {
        for (let i = 0; i < 8; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
    };
    const render = async () => {
        await act(async () => {
            root.render(<ViewEnvContext.Provider value={null}>
                <ArcSourcesProvider sources={{ arc: source, todos: source, savedFilters: source }}>
                    <ArcShellPage route={{ kind: "arcHome" }} homeAssessment onOpenTask={() => {}} />
                </ArcSourcesProvider>
            </ViewEnvContext.Provider>);
        });
        await settle();
    };
    const done = async () => {
        await act(async () => { root.unmount(); });
        if (pristineRect === undefined) Reflect.deleteProperty(window.HTMLElement.prototype, "getBoundingClientRect");
        else Object.defineProperty(window.HTMLElement.prototype, "getBoundingClientRect", pristineRect);
        await window.happyDOM.close();
        store.close();
        rmSync(dir, { recursive: true, force: true });
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    };
    cleanup = done;
    return { store, window, saved, assessments, assessedWith, searches, previews, notes, state, render, settle };
}

function buttonByText(container: HTMLElement | Document, text: string): HTMLButtonElement {
    const found = Array.from(container.querySelectorAll("button")).find((button) => button.textContent?.trim() === text);
    if (!found) throw new Error(`No button "${text}"`);
    return found as HTMLButtonElement;
}

function body(ctx: PageContext): HTMLElement {
    return ctx.window.document.body as unknown as HTMLElement;
}

function configureButton(ctx: PageContext): HTMLButtonElement {
    const button = body(ctx).querySelector<HTMLButtonElement>(".arc-home-configure");
    if (!button) throw new Error("No Configure button");
    return button;
}

async function clickButton(ctx: PageContext, button: HTMLButtonElement): Promise<void> {
    await act(async () => { button.click(); });
    await ctx.settle();
}

async function openConfigure(ctx: PageContext): Promise<void> {
    await clickButton(ctx, configureButton(ctx));
}

// The search debounces, so a test waits for it before it looks at the rows.
async function pause(ctx: PageContext): Promise<void> {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 260)); });
    await ctx.settle();
}

function searchBox(ctx: PageContext): HTMLInputElement {
    const input = body(ctx).querySelector<HTMLInputElement>('input[aria-label="Search notes"]');
    if (!input) throw new Error("No search field");
    return input;
}

function typeSearch(ctx: PageContext, value: string): Promise<void> {
    const input = searchBox(ctx);
    const setValue = Object.getOwnPropertyDescriptor(ctx.window.HTMLInputElement.prototype, "value")?.set;
    setValue?.call(input, value);
    return act(async () => { input.dispatchEvent(new ctx.window.Event("input", { bubbles: true })); });
}

function noteRow(ctx: PageContext, title: string): HTMLElement {
    const row = Array.from(body(ctx).querySelectorAll<HTMLElement>(".arc-home-configure-list li"))
        .find((node) => node.querySelector(".arc-home-configure-name")?.textContent === title);
    if (!row) throw new Error(`No row for "${title}"`);
    return row;
}

function checkboxIn(row: HTMLElement): HTMLInputElement {
    const box = row.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (!box) throw new Error("No checkbox in row");
    return box;
}

async function setNote(ctx: PageContext, title: string, checked: boolean): Promise<void> {
    const box = checkboxIn(noteRow(ctx, title));
    if (box.checked === checked) return;
    await act(async () => { box.click(); });
    await ctx.settle();
}

async function chooseFromSearch(ctx: PageContext, query: string, title: string): Promise<void> {
    await typeSearch(ctx, query);
    await pause(ctx);
    await setNote(ctx, title, true);
}

function sheetText(ctx: PageContext): string {
    return body(ctx).querySelector('[data-overlay="arc-configure"]')?.textContent ?? "";
}

function countText(ctx: PageContext): string {
    return body(ctx).querySelector(".arc-home-configure-count span")?.textContent ?? "";
}

function chosenIds(ctx: PageContext): string[] {
    return ctx.saved.at(-1)?.notes.map((note) => note.id) ?? [];
}

function noteList(count: number, prefix = "notes/n"): ArcHomeSettings["notes"] {
    return Array.from({ length: count }, (_, index) => ({ id: `${prefix}${index}.md`, title: `Saved ${index}` }));
}

describe("configure notes", () => {
    test("@core the button shows the number of chosen notes", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: noteList(2) } });
        await ctx.render();
        expect(configureButton(ctx).getAttribute("aria-label")).toBe("Configure, 2 notes chosen");
    });

    test("the dialog says what the last assessment read", async () => {
        const ctx = await setup();
        await ctx.render();
        await openConfigure(ctx);
        expect(sheetText(ctx)).toContain("Last assessment: read ");
    });

    test("choosing notes from a search adds them in the order chosen", async () => {
        const ctx = await setup();
        await ctx.render();
        await openConfigure(ctx);
        await chooseFromSearch(ctx, "beta", "Beta review");
        await chooseFromSearch(ctx, "alpha", "Alpha plan");
        expect(countText(ctx)).toBe("2 of 20 chosen");
        expect(checkboxIn(noteRow(ctx, "Alpha plan")).checked).toBe(true);
        await clickButton(ctx, buttonByText(body(ctx), "Save selection"));
        expect(chosenIds(ctx)).toEqual(["notes/beta.md", "notes/alpha.md"]);
    });

    test("@core saving the chosen notes saves once and never assesses", async () => {
        const ctx = await setup();
        await ctx.render();
        const savesBefore = ctx.saved.length;
        await openConfigure(ctx);
        await chooseFromSearch(ctx, "alpha", "Alpha plan");
        await chooseFromSearch(ctx, "beta", "Beta review");
        await clickButton(ctx, buttonByText(body(ctx), "Save selection"));
        expect(ctx.saved.length).toBe(savesBefore + 1);
        expect(chosenIds(ctx)).toEqual(["notes/alpha.md", "notes/beta.md"]);
        expect(ctx.assessments.length).toBe(0);
        expect(sheetText(ctx)).toBe("");
    });

    test("@core Assess after saving passes exactly the chosen ids in order", async () => {
        const ctx = await setup();
        await ctx.render();
        await openConfigure(ctx);
        await chooseFromSearch(ctx, "beta", "Beta review");
        await chooseFromSearch(ctx, "alpha", "Alpha plan");
        await clickButton(ctx, buttonByText(body(ctx), "Save selection"));
        await clickButton(ctx, buttonByText(body(ctx), "Assess"));
        expect(ctx.assessedWith).toEqual([["notes/beta.md", "notes/alpha.md"]]);
    });

    test("changing a choice unchecks one note and leaves the others", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: [{ id: "notes/alpha.md", title: "Alpha plan" }, { id: "notes/beta.md", title: "Beta review" }] } });
        await ctx.render();
        await openConfigure(ctx);
        await setNote(ctx, "Alpha plan", false);
        expect(countText(ctx)).toBe("1 of 20 chosen");
        await clickButton(ctx, buttonByText(body(ctx), "Save selection"));
        expect(chosenIds(ctx)).toEqual(["notes/beta.md"]);
    });

    test("@core Cancel and Escape change nothing", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: noteList(1) } });
        await ctx.render();
        const savesBefore = ctx.saved.length;
        await openConfigure(ctx);
        await chooseFromSearch(ctx, "alpha", "Alpha plan");
        await clickButton(ctx, buttonByText(body(ctx), "Cancel"));
        await openConfigure(ctx);
        await chooseFromSearch(ctx, "beta", "Beta review");
        await act(async () => {
            ctx.window.dispatchEvent(new ctx.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        });
        await ctx.settle();
        expect(sheetText(ctx)).toBe("");
        expect(ctx.saved.length).toBe(savesBefore);
        expect(configureButton(ctx).getAttribute("aria-label")).toBe("Configure, 1 note chosen");
    });

    test("an empty search lists the notes", async () => {
        const ctx = await setup();
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        expect(ctx.searches[0]?.query).toBe("");
        expect(noteRow(ctx, "Alpha plan").textContent).toContain("notes/alpha.md");
    });

    test("a note shows its own first words, without search marks", async () => {
        const ctx = await setup();
        ctx.notes.search = async () => ({
            ok: true, nextOffset: undefined,
            notes: [{ id: "notes/alpha.md", title: "Alpha plan", snippet: "Keep the ⟦rota⟧ short.", path: "notes/alpha.md", updatedAt: 3 }],
        });
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        const row = noteRow(ctx, "Alpha plan");
        expect(row.querySelector(".arc-home-configure-summary")?.textContent).toBe("Keep the rota short.");
        expect(row.querySelector(".arc-home-configure-name")?.getAttribute("title")).toBe("notes/alpha.md");
    });

    test("an untitled note outside every folder is named, with no tooltip", async () => {
        const ctx = await setup();
        ctx.notes.search = async () => ({
            ok: true, nextOffset: undefined, notes: [{ id: "note-1", title: "", snippet: "", path: "", updatedAt: 3 }],
        });
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        const row = noteRow(ctx, "Untitled note");
        expect(row.querySelector(".arc-home-configure-name")?.hasAttribute("title")).toBe(false);
        expect(row.querySelector(".arc-home-configure-summary")).toBeNull();
    });

    test("first words cut by the Notes list end at a whole word", async () => {
        const ctx = await setup();
        const snippet = "Every keeper signs the rota before the lamp is lit. ".repeat(3).slice(0, 125);
        ctx.notes.search = async () => ({
            ok: true, nextOffset: undefined, notes: [{ id: "note-1", title: "Rota", snippet, path: "", updatedAt: 3 }],
        });
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        const shown = noteRow(ctx, "Rota").querySelector(".arc-home-configure-summary")?.textContent ?? "";
        expect(shown.endsWith(" Every keeper signs…")).toBe(true);
        expect(snippet.startsWith(shown.slice(0, -1))).toBe(true);
    });

    test("Load more asks for the next page of the same search", async () => {
        const ctx = await setup();
        ctx.notes.search = async (request) => request.offset === 0
            ? { ok: true, notes: [LIBRARY[0]!], nextOffset: 50 }
            : { ok: true, notes: [LIBRARY[1]!], nextOffset: undefined };
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        await clickButton(ctx, buttonByText(body(ctx), "Load more"));
        expect(ctx.searches.at(-1)?.offset).toBe(50);
        expect(noteRow(ctx, "Beta review").textContent).toContain("notes/beta.md");
    });

    test("a late answer to an old search is ignored", async () => {
        const ctx = await setup();
        let answerOld: (result: NotesSearchResult) => void = () => {};
        ctx.notes.search = (request) => request.query === "old"
            ? new Promise<NotesSearchResult>((resolve) => { answerOld = resolve; })
            : Promise.resolve({ ok: true, notes: libraryNotes(request.query), nextOffset: undefined });
        await ctx.render();
        await openConfigure(ctx);
        await typeSearch(ctx, "old");
        await pause(ctx);
        await typeSearch(ctx, "alpha");
        await pause(ctx);
        await act(async () => { answerOld({ ok: true, notes: [LIBRARY[1]!], nextOffset: undefined }); });
        await ctx.settle();
        const list = body(ctx).querySelector(".arc-home-configure-list")?.textContent ?? "";
        expect(list).toContain("Alpha plan");
        expect(list).not.toContain("Beta review");
    });

    test("a chosen note shows checked and is not listed twice", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: [{ id: "notes/alpha.md", title: "Alpha plan" }] } });
        await ctx.render();
        await openConfigure(ctx);
        await typeSearch(ctx, "alpha");
        await pause(ctx);
        const rows = Array.from(body(ctx).querySelectorAll(".arc-home-configure-list li"))
            .filter((node) => node.textContent?.includes("Alpha plan"));
        expect(rows.length).toBe(1);
        expect(checkboxIn(rows[0] as HTMLElement).checked).toBe(true);
    });

    test("@core the limit disables unchosen notes at 20 and says why", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: noteList(20) } });
        await ctx.render();
        await openConfigure(ctx);
        await typeSearch(ctx, "alpha");
        await pause(ctx);
        expect(checkboxIn(noteRow(ctx, "Alpha plan")).disabled).toBe(true);
        expect(sheetText(ctx)).toContain("An assessment reads at most 20 notes.");
        expect(countText(ctx)).toBe("20 of 20 chosen");
    });

    test("a chosen note can still be unchecked at the limit", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: noteList(20) } });
        await ctx.render();
        await openConfigure(ctx);
        await typeSearch(ctx, "saved 0");
        await pause(ctx);
        expect(checkboxIn(noteRow(ctx, "Saved 0")).disabled).toBe(false);
        await setNote(ctx, "Saved 0", false);
        expect(countText(ctx)).toBe("19 of 20 chosen");
    });

    test("Clear all appears only when more than one note is chosen and empties the list", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: noteList(1) } });
        await ctx.render();
        await openConfigure(ctx);
        expect(body(ctx).textContent).not.toContain("Clear all");
        await chooseFromSearch(ctx, "alpha", "Alpha plan");
        expect(sheetText(ctx)).toContain("Clear all");
        await clickButton(ctx, buttonByText(body(ctx), "Clear all"));
        expect(countText(ctx)).toBe("0 of 20 chosen");
        await clickButton(ctx, buttonByText(body(ctx), "Save selection"));
        expect(chosenIds(ctx)).toEqual([]);
    });

    test("a note that no longer exists keeps its row, checked, titled by its id", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: [{ id: "notes/gone.md", title: "" }] } });
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        expect(checkboxIn(noteRow(ctx, "notes/gone.md")).checked).toBe(true);
        await clickButton(ctx, buttonByText(body(ctx), "Save selection"));
        expect(chosenIds(ctx)).toEqual(["notes/gone.md"]);
    });

    test("preview shows the text as plain text", async () => {
        const ctx = await setup();
        ctx.notes.preview = async () => ({ ok: true, title: "Alpha plan", text: "<b>bold</b> line" });
        await ctx.render();
        await openConfigure(ctx);
        await chooseFromSearch(ctx, "alpha", "Alpha plan");
        await clickButton(ctx, buttonByText(noteRow(ctx, "Alpha plan"), "Preview"));
        const text = body(ctx).querySelector(".arc-home-note-text");
        expect(text?.textContent).toBe("<b>bold</b> line");
        expect(text?.querySelector("b")).toBeNull();
        expect(ctx.previews).toEqual(["notes/alpha.md"]);
    });

    test("a preview at the 4000 character cap says it is cut", async () => {
        const ctx = await setup();
        ctx.notes.preview = async () => ({ ok: true, title: "Alpha plan", text: "x".repeat(4000) });
        await ctx.render();
        await openConfigure(ctx);
        await chooseFromSearch(ctx, "alpha", "Alpha plan");
        await clickButton(ctx, buttonByText(noteRow(ctx, "Alpha plan"), "Preview"));
        expect(sheetText(ctx)).toContain("Only the first 4000 characters are shown.");
    });

    test("a preview that fails shows its reason in an alert under the row", async () => {
        const ctx = await setup();
        ctx.notes.preview = async () => ({ ok: false, reason: "The note did not open." });
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        await clickButton(ctx, buttonByText(noteRow(ctx, "Alpha plan"), "Preview"));
        const alert = noteRow(ctx, "Alpha plan").querySelector('[role="alert"]');
        expect(alert?.textContent).toBe("The note did not open.");
    });

    test("a preview opens under its own row, one at a time, and hides again", async () => {
        const ctx = await setup();
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        await clickButton(ctx, buttonByText(noteRow(ctx, "Alpha plan"), "Preview"));
        await clickButton(ctx, buttonByText(noteRow(ctx, "Beta review"), "Preview"));
        expect(noteRow(ctx, "Alpha plan").querySelector(".arc-home-note-text")).toBeNull();
        expect(noteRow(ctx, "Beta review").querySelector(".arc-home-note-text")?.textContent).toBe("Text of Beta review");
        await clickButton(ctx, buttonByText(noteRow(ctx, "Beta review"), "Hide"));
        expect(body(ctx).querySelector(".arc-home-note-text")).toBeNull();
    });

    test("with search unavailable the reason shows and chosen notes can be unchecked", async () => {
        const ctx = await setup({ savedHome: { ...DEFAULT_ARC_HOME_SETTINGS, notes: [{ id: "notes/alpha.md", title: "Alpha plan" }] } });
        ctx.notes.search = async () => ({ ok: false, reason: "Notes is turned off." });
        await ctx.render();
        await openConfigure(ctx);
        await pause(ctx);
        expect(body(ctx).querySelector('[role="alert"]')?.textContent).toBe("Notes is turned off.");
        await setNote(ctx, "Alpha plan", false);
        expect(countText(ctx)).toBe("0 of 20 chosen");
        await clickButton(ctx, buttonByText(body(ctx), "Save selection"));
        expect(chosenIds(ctx)).toEqual([]);
    });

    test("focus goes to the search field on opening and back to Configure on closing", async () => {
        const ctx = await setup();
        await ctx.render();
        await openConfigure(ctx);
        expect(ctx.window.document.activeElement).toBe(searchBox(ctx));
        await clickButton(ctx, buttonByText(body(ctx), "Cancel"));
        expect(ctx.window.document.activeElement?.classList.contains("arc-home-configure")).toBe(true);
    });

    test("Configure stays open during an assessment and says the notes are used by the next one", async () => {
        const ctx = await setup();
        await ctx.render();
        await clickButton(ctx, buttonByText(body(ctx), "Assess"));
        await openConfigure(ctx);
        expect(sheetText(ctx)).toContain("Used by the next assessment.");
        await act(async () => { ctx.assessments[0]!.resolve({ ok: true }); });
        await ctx.settle();
    });
});
