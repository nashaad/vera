import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { resetFavoriteEntries } from "../../clients/ui/src/models/favorites.ts";
import { ModelsBrowser } from "../../clients/ui/src/models/browser/ModelsBrowser.tsx";
import type { ModelControls } from "../../clients/ui/src/models/controls.ts";
import type { ModelChoice, ModelEntry, ModelSettings } from "../../clients/ui/src/models/settings.ts";

test("selection, keyboard, double click and offered filter in Settings browser", async () => {
    resetFavoriteEntries();
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = { window, document: window.document, navigator: window.navigator, Node: window.Node, HTMLElement: window.HTMLElement, HTMLInputElement: window.HTMLInputElement, Event: window.Event, MouseEvent: window.MouseEvent, KeyboardEvent: window.KeyboardEvent, IS_REACT_ACT_ENVIRONMENT: true };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const make = (model: string, available: boolean): ModelEntry => ({ provider: "one", model, label: model, available, verified: true, hidden: false, recommended: false, levels: [] });
    const settings: ModelSettings = { provider: "one", model: "alpha", efforts: [], shortlist: [], catalog: [make("alpha", true), make("beta", true), make("gone", false)] };
    const picks: ModelChoice[] = [];
    const controls = {
        settings,
        choice: { provider: "one", model: "alpha" },
        enabled: true,
        catalogBridge: {
            listProviders: async () => ({ ok: true, providers: [], needsSetup: false }),
            refreshCatalog: async () => ({ ok: true, settings: {} }),
        },
        reloadCatalog: async () => undefined,
        actions: { pick: (choice: ModelChoice) => picks.push(choice), shortlist: async () => undefined, probe: async () => ({ ok: true }) },
    } as unknown as ModelControls;
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        await act(async () => { root.render(<ModelsBrowser controls={controls} />); });
        const rows = () => Array.from(container.querySelectorAll(".models-row:not(.models-row-head)"));
        expect(container.querySelector(".models-list-head")?.textContent).toContain("Context");
        expect(container.querySelector(".models-search")?.classList.contains("search-field")).toBe(true);
        expect((container.querySelector(".models-provider select") as HTMLSelectElement | null)?.getAttribute("aria-label")).toBe("Provider");
        expect(container.querySelector(".models-check")?.textContent).toContain("Hide not offered");
        expect(container.querySelector(".models-list-footer")?.textContent).toContain("3 models, 1 not offered now");
        const firstRow = rows()[0]!;
        const nameCell = firstRow.children[0]!;
        expect(nameCell.classList.contains("models-col-name")).toBe(true);
        expect(nameCell.querySelector(".models-row-use")).not.toBeNull();
        expect(firstRow.children[1]!.classList.contains("models-col-context")).toBe(true);
        expect(firstRow.children[3]!.classList.contains("models-col-pin")).toBe(true);
        await act(async () => { rows()[1]!.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
        expect(picks).toEqual([]);
        expect(container.querySelector(".models-detail-name")?.textContent).toBe("beta");
        expect(container.querySelector(".models-detail")?.getAttribute("data-open")).toBe("true");
        await act(async () => { container.querySelector<HTMLButtonElement>(".models-detail-close")!.click(); });
        expect(container.querySelector(".models-detail")?.getAttribute("data-open")).toBeNull();
        await act(async () => { rows()[1]!.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
        expect(container.querySelector(".models-detail")?.getAttribute("data-open")).toBe("true");
        let sheetSawEscape = false;
        const sheetListener = () => { sheetSawEscape = true; };
        window.addEventListener("keydown", sheetListener);
        await act(async () => { window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
        expect(container.querySelector(".models-detail")?.getAttribute("data-open")).toBe("true");
        expect(sheetSawEscape).toBe(true);
        sheetSawEscape = false;
        (container.querySelector(".models-detail") as HTMLElement).style.position = "absolute";
        await act(async () => { window.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
        window.removeEventListener("keydown", sheetListener);
        expect(container.querySelector(".models-detail")?.getAttribute("data-open")).toBeNull();
        expect(sheetSawEscape).toBe(false);
        await act(async () => { container.querySelector(".models-list")!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
        expect(picks).toEqual([{ provider: "one", model: "beta" }]);
        await act(async () => { rows()[0]!.dispatchEvent(new window.MouseEvent("dblclick", { bubbles: true })); });
        expect(picks).toHaveLength(2);
        expect(rows()[2]!.querySelector(".models-row-use")).toBeNull();
        await act(async () => { rows()[2]!.dispatchEvent(new window.MouseEvent("click", { bubbles: true })); });
        expect(container.querySelector(".models-detail-name")?.textContent).toBe("gone");
        expect(container.querySelector(".models-detail-provider")?.textContent).toContain("not offered now");
        expect(container.textContent).not.toContain("Listed by one but not offered right now.");
        const checkbox = container.querySelector('input[type="checkbox"]') as HTMLInputElement;
        await act(async () => { checkbox.click(); });
        expect(rows()).toHaveLength(2);
        const many = Array.from({ length: 100 }, (_, index) => make(`item-${index}`, true));
        await act(async () => { root.render(<ModelsBrowser choice={{ provider: "one", model: "alpha" }} controls={{ ...controls, settings: { ...settings, catalog: many } }} />); });
        expect(Array.from(container.querySelectorAll("button")).some((button) => button.textContent === "+ Add provider")).toBe(true);
        expect(container.querySelector(".models-target")).toBeNull();
        const list = container.querySelector(".models-list")!;
        for (let index = 0; index < 70; index += 1) {
            await act(async () => { list.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
        }
        expect(container.querySelector(".models-detail-name")?.textContent).toBe("item-70");
        expect(rows().length).toBeLessThan(20);
        await act(async () => { list.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
        expect(picks.at(-1)).toEqual({ provider: "one", model: "item-70" });
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
