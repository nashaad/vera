import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { ToolLoadingPatch, ToolSettings } from "../../src/host/tool-settings.ts";
import { ToolsSection } from "../../clients/ui/src/pages/settings/ToolsSection.tsx";
import { CACHE_TIP_TEXT, ON_DEMAND_TIP_HEADING, ON_DEMAND_TIP_TEXT } from "../../clients/ui/src/pages/settings/tools/ToolsTip.tsx";

interface Bridge {
    readToolSettings: () => Promise<ToolSettings>;
    setToolLoading: (patch: ToolLoadingPatch) => Promise<ToolSettings | undefined>;
}

const SETTINGS: ToolSettings = {
    groups: [
        {
            key: "arc",
            name: "Arc",
            kind: "core",
            connected: true,
            canBeOnDemand: false,
            tools: [
                { name: "arc_task_list", estimatedTokens: 120, state: "always" },
                { name: "arc_task_get", estimatedTokens: 80, state: "always" },
            ],
        },
        {
            key: "web",
            name: "Web",
            kind: "mcp",
            connected: true,
            canBeOnDemand: false,
            tools: [
                { name: "web_fetch", estimatedTokens: 185, state: "always" },
                { name: "web_download", estimatedTokens: 0, state: "off", reason: "denied_by_rule" },
                { name: "web_search", estimatedTokens: 0, state: "off", reason: "turned_off", setting: "off" },
            ],
        },
        {
            key: "notes",
            name: "Notes",
            kind: "core",
            connected: true,
            canBeOnDemand: false,
            setting: "always",
            tools: [
                { name: "notes_a", estimatedTokens: 0, state: "off", reason: "ships_off" },
                { name: "notes_b", estimatedTokens: 0, state: "off", reason: "ships_off" },
                { name: "notes_c", estimatedTokens: 0, state: "off", reason: "ships_off" },
            ],
        },
        { key: "linear", name: "linear", kind: "mcp", connected: false, canBeOnDemand: false, tools: [] },
    ],
    unknown: [{ kind: "tool", name: "jira", setting: "always" }],
    toolsOmitted: 0,
};

// Browser lists first in the host's order, but its on-demand tools rank it above Arc on first load; Notes is off.
const LOADING: ToolSettings = {
    groups: [
        {
            key: "arc",
            name: "Arc",
            kind: "core",
            connected: true,
            canBeOnDemand: false,
            tools: [
                { name: "arc_task_list", estimatedTokens: 120, state: "always" },
                { name: "arc_task_get", estimatedTokens: 80, state: "always" },
            ],
        },
        {
            key: "notes",
            name: "Notes",
            kind: "core",
            connected: true,
            canBeOnDemand: true,
            tools: [{ name: "notes_a", estimatedTokens: 0, state: "off", reason: "ships_off" }],
        },
        {
            key: "browser",
            name: "Browser",
            kind: "extension",
            connected: true,
            canBeOnDemand: true,
            tools: [
                { name: "browser_open", estimatedTokens: 200, state: "always" },
                { name: "browser_click", estimatedTokens: 300, state: "on_demand" },
                { name: "browser_type", estimatedTokens: 150, state: "on_demand" },
            ],
        },
    ],
    unknown: [],
    loaderTokens: 90,
    toolsOmitted: 0,
};

interface Deferred<T> {
    readonly promise: Promise<T>;
    readonly resolve: (value: T) => void;
    readonly reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
    let resolve: (value: T) => void = () => undefined;
    let reject: (error: unknown) => void = () => undefined;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

interface Harness {
    readonly container: HTMLElement;
    readonly bridge: Bridge;
    readonly saves: ToolLoadingPatch[];
    readonly text: () => string;
    readonly button: (label: string) => HTMLButtonElement;
    readonly click: (element: HTMLElement) => Promise<void>;
    readonly settle: () => Promise<void>;
    readonly focusWindow: () => Promise<void>;
    readonly close: () => Promise<void>;
}

function mount(bridgeOverrides: Partial<Bridge> = {}): Harness {
    const window = new Window({ url: "https://example.test/" });
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        Event: window.Event,
        KeyboardEvent: window.KeyboardEvent,
        getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const saves: ToolLoadingPatch[] = [];
    const bridge: Bridge = {
        readToolSettings: () => Promise.resolve(SETTINGS),
        setToolLoading: (patch) => {
            saves.push(patch);
            return Promise.resolve(SETTINGS);
        },
        ...bridgeOverrides,
    };
    (window as unknown as { veraDesktop: Bridge }).veraDesktop = bridge;
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);

    const settle = async (): Promise<void> => {
        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
        });
    };
    const button = (label: string): HTMLButtonElement => {
        const found = [...container.querySelectorAll("button")].find(
            (candidate) => candidate.getAttribute("aria-label") === label || candidate.getAttribute("aria-label")?.startsWith(`${label}: `) || (candidate.textContent?.includes(label) === true && candidate.closest(".tools-share-bar") === null),
        );
        if (found === undefined) throw new Error(`No button named ${label}`);
        return found as unknown as HTMLButtonElement;
    };
    const click = async (element: HTMLElement): Promise<void> => {
        await act(async () => element.click());
        await settle();
    };

    return {
        container: container as unknown as HTMLElement,
        bridge,
        saves,
        text: () => container.textContent ?? "",
        button,
        click,
        settle,
        focusWindow: async () => {
            await act(async () => {
                window.dispatchEvent(new window.Event("focus"));
            });
            await settle();
        },
        close: async () => {
            await act(async () => root.unmount());
            await window.happyDOM.close();
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor);
                else Reflect.deleteProperty(globalThis, key);
            }
        },
        ...{ render: async () => {
            await act(async () => root.render(<ToolsSection />));
            await settle();
        } },
    } as Harness & { render: () => Promise<void> };
}

async function open(harness: Harness & { render: () => Promise<void> }, label: string): Promise<void> {
    await harness.click(harness.button(label));
}

// happy-dom input events do not reach React's change plugin in this harness,
// so the handler React attached is called directly with the new value.
function setInputValue(input: HTMLInputElement, value: string): void {
    const view = input.ownerDocument.defaultView!;
    const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, "value")!.set!;
    setter.call(input, value);
    const propsKey = Object.keys(input).find((key) => key.startsWith("__reactProps"));
    if (propsKey === undefined) throw new Error("No React props on input");
    const props = (input as unknown as Record<string, { onChange: (event: unknown) => void }>)[propsKey];
    props.onChange({ currentTarget: input, target: input });
}

function menuItems(harness: Harness): HTMLElement[] {
    return [...harness.container.querySelectorAll<HTMLElement>("[role=\"menuitemradio\"]")];
}

async function pickMenuItem(harness: Harness, label: string): Promise<void> {
    const item = menuItems(harness).find((candidate) => candidate.textContent === label);
    if (item === undefined) throw new Error(`No menu item ${label}`);
    await harness.click(item);
}

test("the summary counts the sent tools and the group menus show Always, Mixed and their setting", async () => {
    const harness = mount();
    try {
        await harness.render();
        expect(harness.text()).toContain("About 385 tokens of tools sent with each request");
        expect(harness.text()).toContain("3 tools in 2 groups");
        expect(harness.button("Setting for Arc").textContent).toBe("Always");
        expect(harness.button("Setting for Web").textContent).toBe("Mixed");
        expect(harness.button("Setting for Notes").textContent).toBe("Always");
        expect(harness.text()).toContain("3 Notes tools are off by default");
        expect(harness.text()).toContain("Not connected");
    } finally {
        await harness.close();
    }
});

test("a Mixed group marks nothing in its menu", async () => {
    const harness = mount();
    try {
        await harness.render();
        await harness.click(harness.button("Setting for Web"));
        expect(menuItems(harness).map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false"]);
    } finally {
        await harness.close();
    }
});

test("choosing a group value sends only that group's entry", async () => {
    const harness = mount();
    try {
        await harness.render();
        await harness.click(harness.button("Setting for Arc"));
        await pickMenuItem(harness, "Off");
        expect(harness.saves).toEqual([{ groups: { arc: "off" } }]);
    } finally {
        await harness.close();
    }
});

test("reset on a group clears the group and each tool that has an entry, in one patch", async () => {
    const harness = mount();
    try {
        await harness.render();
        const notesReset = harness.container.querySelector<HTMLElement>("[data-group=\"notes\"] .tools-reset");
        if (notesReset === null) throw new Error("No reset on Notes");
        await harness.click(notesReset);
        expect(harness.saves).toEqual([{ groups: { notes: null }, tools: {} }]);
    } finally {
        await harness.close();
    }
});

test("a tool's Same as group sends null for that tool", async () => {
    const harness = mount();
    try {
        await harness.render();
        await open(harness, "Web");
        await harness.click(harness.button("Setting for web_search"));
        await pickMenuItem(harness, "Same as group");
        expect(harness.saves).toEqual([{ tools: { web_search: null } }]);
        await harness.click(harness.button("Setting for web_fetch"));
        await pickMenuItem(harness, "Off");
        expect(harness.saves.at(-1)).toEqual({ tools: { web_fetch: "off" } });
    } finally {
        await harness.close();
    }
});

test("a blocked tool shows Off, its menu is disabled, and it is not counted", async () => {
    const harness = mount();
    try {
        await harness.render();
        await open(harness, "Web");
        expect(harness.button("Setting for web_download").textContent).toBe("Off");
        expect(harness.button("Setting for web_download").disabled).toBe(true);
        expect(harness.text()).toContain("Blocked by a permission rule");
        expect(harness.text()).toContain("3 tools in 2 groups");
    } finally {
        await harness.close();
    }
});

test("an unconnected server has no arrow or count, and its menu still saves", async () => {
    const harness = mount();
    try {
        await harness.render();
        expect(harness.container.querySelector("[data-group=\"linear\"] .tools-toggle")).toBeNull();
        expect(harness.container.querySelector("[data-group=\"linear\"]")?.textContent).not.toContain("tools");
        await harness.click(harness.button("Setting for linear"));
        await pickMenuItem(harness, "Off");
        expect(harness.saves).toEqual([{ groups: { linear: "off" } }]);
    } finally {
        await harness.close();
    }
});

test("Remove on an unknown entry sends null for it", async () => {
    const harness = mount();
    try {
        await harness.render();
        expect(harness.text()).toContain("No installed tool or connected server has a tool by this name.");
        await harness.click(harness.button("Remove"));
        expect(harness.saves).toEqual([{ tools: { jira: null } }]);
    } finally {
        await harness.close();
    }
});

test("search opens the group whose tools match and hides the rest", async () => {
    const harness = mount();
    try {
        await harness.render();
        const input = harness.container.querySelector<HTMLInputElement>(".tools-search");
        if (input === null) throw new Error("No search field");
        await act(async () => setInputValue(input, "fetch"));
        await harness.settle();
        expect(harness.text()).toContain("web_fetch");
        expect(harness.text()).not.toContain("arc_task_list");
        expect(harness.button("Web").getAttribute("aria-expanded")).toBe("true");
        await act(async () => setInputValue(input, "zzz"));
        await harness.settle();
        expect(harness.text()).toContain("No tools match");
    } finally {
        await harness.close();
    }
});

test("a save failure says so and keeps the last saved state", async () => {
    const harness = mount({ setToolLoading: () => Promise.reject(new Error("disk full")) });
    try {
        await harness.render();
        await harness.click(harness.button("Setting for Arc"));
        await pickMenuItem(harness, "Off");
        expect(harness.text()).toContain("Could not save the setting: disk full");
        expect(harness.button("Setting for Arc").textContent).toBe("Always");
    } finally {
        await harness.close();
    }
});

test("an answer that arrives after a newer one is ignored", async () => {
    const first = deferred<ToolSettings>();
    const second = deferred<ToolSettings>();
    const pending = [first, second];
    const harness = mount({ readToolSettings: () => pending.shift()!.promise });
    try {
        await harness.render();
        await harness.focusWindow();
        await act(async () => second.resolve({ ...SETTINGS, toolsOmitted: 2 }));
        await harness.settle();
        await act(async () => first.resolve({ ...SETTINGS, toolsOmitted: 9 }));
        await harness.settle();
        expect(harness.text()).toContain("2 more tools are not shown.");
        expect(harness.text()).not.toContain("9 more tools");
    } finally {
        await harness.close();
    }
});

test("a save leaves the menus enabled and the focus where it was, and a focus read during it is skipped", async () => {
    const answer = deferred<ToolSettings>();
    let reads = 0;
    const harness = mount({
        readToolSettings: () => { reads++; return Promise.resolve(SETTINGS); },
        setToolLoading: () => answer.promise,
    });
    try {
        await harness.render();
        const readsBefore = reads;
        await harness.click(harness.button("Setting for Arc"));
        await pickMenuItem(harness, "Off");
        expect(harness.button("Setting for Arc").disabled).toBe(false);
        expect(document.activeElement).toBe(harness.button("Setting for Arc"));
        await harness.focusWindow();
        expect(reads).toBe(readsBefore);
        await act(async () => answer.resolve(SETTINGS));
        await harness.focusWindow();
        expect(reads).toBe(readsBefore + 1);
    } finally {
        await harness.close();
    }
});

test("rows keep their place when a save changes the host's order", async () => {
    const reversed = { ...SETTINGS, groups: [...SETTINGS.groups].reverse() };
    const harness = mount({ setToolLoading: () => Promise.resolve(reversed) });
    const shown = () => [...harness.container.querySelectorAll(".tools-group")].map((row) => row.getAttribute("data-group"));
    try {
        await harness.render();
        await harness.click(harness.button("Setting for Arc"));
        await pickMenuItem(harness, "Off");
        await harness.settle();
        expect(shown()).toEqual(["arc", "web", "notes", "linear"]);
    } finally {
        await harness.close();
    }
});

test("a second pick made during a save is sent after it", async () => {
    const first = deferred<ToolSettings>();
    const sent: ToolLoadingPatch[] = [];
    const harness = mount({
        setToolLoading: (patch) => {
            sent.push(patch);
            return sent.length === 1 ? first.promise : Promise.resolve(SETTINGS);
        },
    });
    try {
        await harness.render();
        await harness.click(harness.button("Setting for Arc"));
        await pickMenuItem(harness, "Off");
        await harness.click(harness.button("Setting for Web"));
        await pickMenuItem(harness, "Off");
        expect(sent).toEqual([{ groups: { arc: "off" } }]);
        await act(async () => first.reject(new Error("disk full")));
        await harness.settle();
        expect(sent).toEqual([{ groups: { arc: "off" } }, { groups: { web: "off" } }]);
        expect(harness.text()).toContain("Could not save the setting: disk full");
    } finally {
        await harness.close();
    }
});

test("a save that worked but could not be read back is read again, with no save error", async () => {
    let reads = 0;
    const harness = mount({
        readToolSettings: () => { reads++; return Promise.resolve(SETTINGS); },
        setToolLoading: () => Promise.resolve(undefined),
    });
    try {
        await harness.render();
        const readsBefore = reads;
        await harness.click(harness.button("Setting for Arc"));
        await pickMenuItem(harness, "Off");
        expect(reads).toBe(readsBefore + 1);
        expect(harness.text()).not.toContain("Could not save");
    } finally {
        await harness.close();
    }
});

test("Reset and Remove move the focus on, and buttons name their row", async () => {
    const harness = mount();
    try {
        await harness.render();
        await harness.click(harness.button("Reset Notes"));
        expect(document.activeElement?.getAttribute("aria-label")).toBe("Setting for Notes: Always");
        await harness.click(harness.button("Remove jira"));
        expect(document.activeElement?.getAttribute("aria-label")).toBe("Search tools");
    } finally {
        await harness.close();
    }
});

test("a group's arrow works during a search, whether its name or a tool matched", async () => {
    const harness = mount();
    const expanded = () => harness.container.querySelector("[data-group=\"web\"] .tools-toggle")?.getAttribute("aria-expanded");
    const toggle = () => harness.click(harness.container.querySelector<HTMLElement>("[data-group=\"web\"] .tools-toggle")!);
    try {
        await harness.render();
        const input = harness.container.querySelector<HTMLInputElement>(".tools-search")!;
        for (const [query, before] of [["web", "false"], ["fetch", "true"]] as const) {
            await act(async () => setInputValue(input, query));
            expect(expanded()).toBe(before);
            await toggle();
            expect(expanded()).toBe(before === "true" ? "false" : "true");
        }
    } finally {
        await harness.close();
    }
});

// The checked item's mark is text too, so it is left out of the label.
function menuLabels(harness: Harness): string[] {
    return menuItems(harness).map((item) => (item.textContent ?? "").replace("✓", ""));
}

function groupOrder(harness: Harness): string[] {
    return [...harness.container.querySelectorAll<HTMLElement>(".tools-group")].map((row) => row.dataset.group ?? "");
}

function partButton(harness: Harness, labelStart: string): HTMLElement {
    const found = [...harness.container.querySelectorAll<HTMLElement>(".tools-share-part")].find((part) => part.getAttribute("aria-label")?.startsWith(labelStart));
    if (found === undefined) throw new Error(`No block starting ${labelStart}`);
    return found;
}

function tipButton(harness: Harness): HTMLElement {
    const found = harness.container.querySelector<HTMLElement>("button[aria-label=\"About these settings\"]");
    if (found === null) throw new Error("No tip button");
    return found;
}

test("a group offers On demand only when its tools can load when needed", async () => {
    const harness = mount({ readToolSettings: () => Promise.resolve(LOADING) });
    try {
        await harness.render();
        await harness.click(harness.button("Setting for Arc"));
        expect(menuLabels(harness)).toEqual(["Always", "Off"]);
    } finally {
        await harness.close();
    }
    const other = mount({ readToolSettings: () => Promise.resolve(LOADING) });
    try {
        await other.render();
        await other.click(other.button("Setting for Notes"));
        expect(menuLabels(other)).toEqual(["Always", "On demand (experimental)", "Off"]);
    } finally {
        await other.close();
    }
});

test("the on-demand menu option is experimental and the button keeps On demand", async () => {
    const settings: ToolSettings = {
        ...LOADING,
        groups: LOADING.groups.map((group) => group.key !== "browser" ? group : {
            ...group,
            tools: group.tools.map((tool) => tool.name === "browser_click" ? { ...tool, setting: "on_demand" as const } : tool),
        }),
    };
    const harness = mount({ readToolSettings: () => Promise.resolve(settings) });
    try {
        await harness.render();
        await open(harness, "Browser");
        expect(harness.button("Setting for browser_click").textContent).toBe("On demand");
        await harness.click(harness.button("Setting for browser_click"));
        expect(menuLabels(harness)).toContain("On demand (experimental)");
        expect(menuLabels(harness)).not.toContain("On demand");
    } finally {
        await harness.close();
    }
});

test("picking On demand sends the group's entry", async () => {
    const harness = mount({ readToolSettings: () => Promise.resolve(LOADING) });
    try {
        await harness.render();
        await harness.click(harness.button("Setting for Notes"));
        await pickMenuItem(harness, "On demand (experimental)");
        expect(harness.saves).toEqual([{ groups: { notes: "on_demand" } }]);
    } finally {
        await harness.close();
    }
});

test("picking On demand for a tool sends the tool's entry", async () => {
    const harness = mount({ readToolSettings: () => Promise.resolve(LOADING) });
    try {
        await harness.render();
        await open(harness, "Browser");
        await harness.click(harness.button("Setting for browser_open"));
        await pickMenuItem(harness, "On demand (experimental)");
        expect(harness.saves).toEqual([{ tools: { browser_open: "on_demand" } }]);
    } finally {
        await harness.close();
    }
});

test("the summary counts on-demand tools, adds the loaders and says what is held back", async () => {
    const harness = mount({ readToolSettings: () => Promise.resolve(LOADING) });
    try {
        await harness.render();
        expect(harness.text()).toContain("About 490 tokens of tools sent with each request");
        expect(harness.text()).toContain("5 tools, 2 more on demand");
        expect(harness.text()).toContain("450 tokens held back until needed");
        expect(partButton(harness, "Loading tools").getAttribute("aria-label")).toBe("Loading tools, 2 tools, about 90 tokens");
    } finally {
        await harness.close();
    }
});

test("first load puts a group with tools on demand above Arc and the groups with neither last", async () => {
    const harness = mount({ readToolSettings: () => Promise.resolve(LOADING) });
    try {
        await harness.render();
        expect(groupOrder(harness)).toEqual(["browser", "arc", "notes"]);
        expect(harness.text()).toContain("2 tools loaded when needed, about 450 tokens");
    } finally {
        await harness.close();
    }
});

test("focusing a block highlights its group row and blurring it clears the highlight", async () => {
    const harness = mount({ readToolSettings: () => Promise.resolve(LOADING) });
    try {
        await harness.render();
        const block = partButton(harness, "Browser, 1 tool, about 200");
        await act(async () => block.focus());
        const row = harness.container.querySelector<HTMLElement>(".tools-group[data-group=\"browser\"]");
        expect(row?.hasAttribute("data-highlighted")).toBe(true);
        expect(harness.container.querySelector(".tools-group[data-group=\"arc\"]")?.hasAttribute("data-highlighted")).toBe(false);
        expect(harness.text()).toContain("Browser, 1 tool, about 200 tokens");
        await act(async () => block.blur());
        expect(harness.container.querySelector(".tools-group[data-group=\"browser\"]")?.hasAttribute("data-highlighted")).toBe(false);
        expect(harness.text()).toContain("5 tools, 2 more on demand");
    } finally {
        await harness.close();
    }
});

test("the tip opens on focus, closes on Escape without reaching the page, and closes on blur", async () => {
    const harness = mount({ readToolSettings: () => Promise.resolve(LOADING) });
    try {
        await harness.render();
        const button = tipButton(harness);
        const view = button.ownerDocument.defaultView!;
        const pageKeys: string[] = [];
        const onPageKey = (event: Event): void => {
            pageKeys.push((event as KeyboardEvent).key);
        };
        button.ownerDocument.addEventListener("keydown", onPageKey);
        await act(async () => button.focus());
        const tip = harness.container.querySelector("[role=\"tooltip\"]");
        expect(tip?.textContent).toBe(`${CACHE_TIP_TEXT}${ON_DEMAND_TIP_HEADING}${ON_DEMAND_TIP_TEXT}`);
        expect(tip?.querySelector(".tools-tip-heading")?.textContent).toBe("On demand");
        expect(tip?.querySelector(".tools-tip-paragraph:last-child")?.textContent).toBe("Experimental. Works best with large MCP servers. Some models have trouble running tools this way.");
        expect(button.getAttribute("aria-describedby")).toBe(harness.container.querySelector("[role=\"tooltip\"]")?.id);
        await act(async () => {
            button.dispatchEvent(new view.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        });
        expect(harness.container.querySelector("[role=\"tooltip\"]")).toBeNull();
        expect(pageKeys).toEqual([]);
        await act(async () => button.focus());
        await act(async () => button.blur());
        expect(harness.container.querySelector("[role=\"tooltip\"]")).toBeNull();
        button.ownerDocument.removeEventListener("keydown", onPageKey);
    } finally {
        await harness.close();
    }
});
