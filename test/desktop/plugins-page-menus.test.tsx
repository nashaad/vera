import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";

import { buildItems } from "../../clients/ui/src/customize/catalog.ts";
import { setPluginListings } from "../../clients/ui/src/plugins/catalog.ts";
import { clearToasts, click, fake, menuItem, openRow, openTab, render, row, settle, Shell, toasts } from "./plugin-harness.tsx";

beforeEach(() => setPluginListings([]));
afterEach(() => {
    setPluginListings();
    clearToasts();
});

const focused = (body: HTMLElement) => body.ownerDocument.activeElement;
const sheet = (body: HTMLElement) => body.querySelector('[data-overlay="plugin-detail"]');
const menu = (body: HTMLElement) => body.querySelector("[role=menu]");

const press = async (element: Element | null | undefined) => {
    expect(element).toBeTruthy();
    (element as HTMLElement).focus();
    await click(element);
};

const keyOn = async (body: HTMLElement, key: string) => {
    const { KeyboardEvent } = body.ownerDocument.defaultView as unknown as typeof globalThis;
    await act(async () => { focused(body)!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })); });
    await settle();
};

test("@core an item keeps its key when a later read finds more items before it", () => {
    const source = { id: "plugins:tern", category: "plugins", name: "tern", description: "", scope: "user", path: "/t", content: "", editable: false };
    const sail = { name: "sail", description: "", manualOnly: false };
    const read = (skills: typeof sail[]) => buildItems({ skills, agents: [], startsOn: "vera", sources: [source as never] }, []);
    const keyOf = (items: ReturnType<typeof read>) => items.find((item) => item.name === "tern")!.key;
    expect(keyOf(read([sail]))).toBe(keyOf(read([])));
});

test("@core a newer message about a plugin replaces the older one", async () => {
    const host = fake({ installed: ["tern-pack"] });
    await render(<Shell />, host, async (body) => {
        await press(row(body, "tern-pack")!.querySelector(".plugin-row-more"));
        await click(menuItem(body, "Turn off"));
        host.off = ["tern-pack"];
        await click(body.querySelector(".plugins-reload"));
        await press(row(body, "tern-pack")!.querySelector(".plugin-row-more"));
        await click(menuItem(body, "Turn on"));
        expect(toasts().filter((toast) => toast !== "Reloaded")).toEqual(["Tern Pack is on. Vera reconnected."]);
    });
});

test("@core scrolling closes a row's menu and returns the focus to its button", async () => {
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        const more = row(body, "tern-pack")!.querySelector(".plugin-row-more")!;
        await press(more);
        const { Event } = body.ownerDocument.defaultView as unknown as typeof globalThis;
        await act(async () => { body.dispatchEvent(new Event("scroll")); });
        await settle();
        expect(menu(body)).toBeNull();
        expect(focused(body)).toBe(more);
    });
});

test("@core a click outside a detail window's menu closes the menu only", async () => {
    await render(<Shell />, fake({ installed: ["tern-pack"] }), async (body) => {
        await openRow(body, "tern-pack");
        await press(sheet(body)!.querySelector("[data-plugin-menu]"));
        await click(body.querySelector(".menu-backdrop"));
        expect(menu(body)).toBeNull();
        expect(sheet(body)).not.toBeNull();
    });
});

test("@core Left and Right switch a detail window's tabs, which take one Tab stop", async () => {
    await render(<Shell />, fake({ skills: [{ name: "sail", scope: "user" }] }), async (body) => {
        await openTab(body, "skills");
        await openRow(body, "sail");
        const tab = (id: string) => sheet(body)!.querySelector<HTMLElement>(`[data-plugin-tab="${id}"]`)!;
        const stops = () => [tab("overview").tabIndex, tab("files").tabIndex];
        expect(stops()).toEqual([0, -1]);
        await press(tab("overview"));
        await keyOn(body, "ArrowRight");
        expect(focused(body)).toBe(tab("files"));
        expect(tab("files").getAttribute("aria-selected")).toBe("true");
        expect(stops()).toEqual([-1, 0]);
        await keyOn(body, "ArrowLeft");
        expect(focused(body)).toBe(tab("overview"));
    });
});

test("@core a command in the facts box carries its full text as its title", async () => {
    await render(<Shell />, fake({ skills: [{ name: "sail", scope: "user" }] }), async (body) => {
        await openTab(body, "skills");
        await openRow(body, "sail");
        const command = sheet(body)!.querySelector(".plugin-fact-command")!;
        expect(command.getAttribute("title")).toBe("/sail");
        const path = sheet(body)!.querySelector(".plugin-fact-path")!;
        expect([...path.querySelectorAll(".plugin-path-part")].map((part) => part.textContent)).toEqual(["/", "skills/", "sail/", "SKILL.md"]);
    });
});

test("@core the folder picker has no divider above Open skills folder", async () => {
    await render(<Shell folders={["/work/harbour"]} />, fake({}), async (body) => {
        await openTab(body, "skills");
        await click(body.querySelector("[data-plugins-folder]"));
        expect(menuItem(body, "Open skills folder")).toBeTruthy();
        expect(menu(body)!.querySelector("[role=separator]")).toBeNull();
    });
});

test("@core a row's menu lines up with the right edge of its button, and the folder picker's with the left", async () => {
    const menuLeft = async (body: HTMLElement, button: HTMLElement) => {
        const { DOMRect } = body.ownerDocument.defaultView as unknown as typeof globalThis;
        body.querySelector<HTMLElement>(".plugins-page")!.getBoundingClientRect = () => new DOMRect(0, 0, 900, 700);
        button.getBoundingClientRect = () => new DOMRect(300, 100, 40, 20);
        await click(button);
        return (menu(body) as HTMLElement).style.left;
    };
    await render(<Shell folders={["/work/harbour"]} />, fake({ installed: ["tern-pack"] }), async (body) => {
        expect(await menuLeft(body, row(body, "tern-pack")!.querySelector(".plugin-row-more")!)).toBe("340px");
        await keyOn(body, "Escape");
        await openTab(body, "skills");
        expect(await menuLeft(body, body.querySelector("[data-plugins-folder]")!)).toBe("300px");
    });
});
