import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";

import { mergeNewChatPrefill } from "../../clients/ui/src/composer/newChatPrefill.ts";
import { setPluginListings } from "../../clients/ui/src/plugins/catalog.ts";
import { skillWarningText } from "../../clients/ui/src/plugins/skillWarnings.ts";
import { clearToasts, click, fake, menuItem, openRow, openTab, render, row, settle, Shell, text, toasts } from "./plugin-harness.tsx";

beforeEach(() => setPluginListings([]));
afterEach(() => {
    setPluginListings();
    clearToasts();
});

// The DOM here does not focus what is clicked, as the window does.
const press = async (element: Element | null | undefined) => {
    expect(element).toBeTruthy();
    (element as HTMLElement).focus();
    await click(element);
};

const escape = async (body: HTMLElement) => {
    const { KeyboardEvent } = body.ownerDocument.defaultView as unknown as typeof globalThis;
    await act(async () => { body.ownerDocument.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
    await settle();
};

const focused = (body: HTMLElement) => body.ownerDocument.activeElement;
const sheet = (body: HTMLElement) => body.querySelector('[data-overlay="plugin-detail"]');
const question = (body: HTMLElement) => body.querySelector('[data-overlay="remove-plugin"]');
const more = (body: HTMLElement, name: string) => row(body, name)!.querySelector(".plugin-row-more");

test("@core a press on the scrim leaves the focus where it is, and closing returns it to the row", async () => {
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        await press(row(body, "tern-pack")!.querySelector(".plugin-row-main"));
        const scrim = sheet(body)!.parentElement!;
        const { MouseEvent } = body.ownerDocument.defaultView as unknown as typeof globalThis;
        const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
        await act(async () => { scrim.dispatchEvent(down); });
        expect(down.defaultPrevented).toBe(true);
        await click(scrim);
        expect(sheet(body)).toBeNull();
        expect(focused(body)).toBe(row(body, "tern-pack")!.querySelector(".plugin-row-main"));
    });
});

test("@core a row's menu button has the focus again after the reconnect brings the row back", async () => {
    let setPhase!: (phase: string) => void;
    function Reconnecting() {
        const [phase, set] = useState("attached");
        setPhase = set;
        return <Shell phase={phase} />;
    }
    const host = fake({ installed: ["tern-pack", "other"] });
    await render(<Reconnecting />, host, async (body) => {
        await press(more(body, "tern-pack"));
        await click(menuItem(body, "Turn off"));
        expect(focused(body)).toBe(more(body, "tern-pack"));

        await act(async () => { setPhase("connecting"); });
        await settle();
        expect(row(body, "tern-pack")).toBeNull();
        await act(async () => { setPhase("attached"); });
        await settle();
        expect(focused(body)).toBe(more(body, "tern-pack"));
    });
});

test("@core turning a plugin off says one thing at a time", async () => {
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        await press(more(body, "tern-pack"));
        await click(menuItem(body, "Turn off"));
        expect(toasts()).toEqual(["Tern Pack is off. Vera reconnected."]);
    });
});

test("@core Escape closes only the question over a detail window, and focus returns to Remove", async () => {
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        await openRow(body, "tern-pack");
        await press(sheet(body)!.querySelector("[data-plugin-remove]"));
        expect(focused(body)?.textContent).toBe("Cancel");

        await escape(body);
        expect(question(body)).toBeNull();
        expect(sheet(body)).not.toBeNull();
        expect(focused(body)).toBe(sheet(body)!.querySelector("[data-plugin-remove]"));
    });
});

test("@core confirming the question closes the detail window too", async () => {
    const host = fake({ installed: ["tern-pack"] });
    await render(<Shell />, host, async (body) => {
        await openRow(body, "tern-pack");
        await press(sheet(body)!.querySelector("[data-plugin-remove]"));
        await press(question(body)!.querySelector("[data-plugin-remove-confirm]"));
        expect(question(body)).toBeNull();
        expect(sheet(body)).toBeNull();
        expect(host.calls).toContainEqual(["removePlugin", "tern-pack"]);
        expect(toasts()).toEqual(["Tern Pack is removed. Vera reconnected."]);
    });
});

test("@core an unsent slash command is replaced by the next one", () => {
    expect(mergeNewChatPrefill("/release-notes", "/create-skill")).toBe("/create-skill");
    expect(mergeNewChatPrefill("/release-notes for May", "/create-skill")).toBe("/create-skill /release-notes for May");
});

test("@core a skill file's name block is shown as source only", async () => {
    await render(<Shell />, fake({ skills: [{ name: "sail", scope: "user" }] }), async (body) => {
        const bridge = (body.ownerDocument.defaultView as any).veraDesktop;
        const read = bridge.readFolderCustomizations;
        bridge.readFolderCustomizations = async () => {
            const answer = await read();
            return { ...answer, sources: answer.sources.map((source: object) => ({ ...source, content: "---\nname: sail\ndescription: Sail\n---\n# Steps" })) };
        };
        await click(body.querySelector(".plugins-reload"));
        await openTab(body, "skills");
        await openRow(body, "sail");
        const shown = () => text(sheet(body)!.querySelector(".plugin-markdown"));
        expect(shown()).toBe("Steps");
        await click(sheet(body)!.querySelector('[data-plugin-tab="files"]'));
        expect(shown()).toBe("Steps");
        await click(sheet(body)!.querySelector('[data-plugin-file-view="source"]'));
        expect(text(sheet(body)!.querySelector(".plugin-source"))).toContain("name: sail");
    });
});

test("@core an item with no file has no Files tab and no empty facts", async () => {
    const reef = { id: "reef", version: "1.0.0", themes: [], commands: [], menus: {}, hasMain: false, hasCommands: false, hasUnavailableContributions: false, included: false, enabled: true };
    const host = fake({ extensions: [reef as never] });
    await render(<Shell />, host, async (body) => {
        await openRow(body, "reef");
        expect(sheet(body)!.querySelector("[role=tablist]")).toBeNull();
        expect(text(sheet(body))).not.toMatch(/No file|Not available|None|Files/);
    });
});

test("@core a skill name that is too long is said without its path, and not during a search", async () => {
    const warning = "/home/person/.vera/skills/very-long: Vera skill name exceeds the 64-character limit";
    const sentence = "The skill in “very-long” was not loaded because its name is too long.";
    expect(skillWarningText(warning)).toBe(sentence);
    await render(<Shell />, fake({ skillWarnings: [warning] }), async (body) => {
        await openTab(body, "skills");
        expect(text(body.querySelector(".plugins-warning"))).toBe(sentence);
        const input = body.querySelector("input[type=search]") as HTMLInputElement;
        const { HTMLInputElement: Input, Event } = body.ownerDocument.defaultView as unknown as typeof globalThis;
        await act(async () => {
            Object.getOwnPropertyDescriptor(Input.prototype, "value")!.set!.call(input, "sail");
            input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await settle();
        expect(body.querySelector(".plugins-warning")).toBeNull();
    });
});
