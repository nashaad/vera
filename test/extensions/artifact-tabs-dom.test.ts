import { expect, test } from "bun:test";
import { Window, type HTMLElement as HappyHTMLElement } from "happy-dom";

const pagePath = "../../extensions/artifacts/page.ts";

test("artifact tab navigation releases the previous DOM and embed", async () => {
    const window = new Window({ url: "http://page-server/artifacts?session=s1&artifact=one" });
    const globals = globalThis as Record<string, unknown>;
    const previous = new Map<string, unknown>();
    for (const key of ["window", "document", "Node", "HTMLElement", "HTMLTextAreaElement", "KeyboardEvent", "localStorage", "CSS", "fetch"]) previous.set(key, globals[key]);
    let resolvePost: ((response: Response) => void) | undefined;
    let postStarted: (() => void) | undefined;
    const posted = new Promise<void>((resolve) => { postStarted = resolve; });
    Object.assign(globals, {
        window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
        HTMLTextAreaElement: window.HTMLTextAreaElement, KeyboardEvent: window.KeyboardEvent, localStorage: window.localStorage, CSS: window.CSS,
        fetch: async (input: string, init?: RequestInit) => {
            const url = new URL(input, "http://page-server/");
            if (url.pathname.endsWith("comments") && init?.method === "POST") {
                postStarted?.();
                return new Promise<Response>((resolve) => { resolvePost = resolve; });
            }
            if (url.pathname.endsWith("session-tabs")) return Response.json({ total: 2, artifacts: [{ name: "one", title: "One" }, { name: "two", title: "Two" }] });
            const name = url.searchParams.get("artifact");
            return Response.json({ sessionId: "s1", name, title: name, viewer: "Crow", exists: true, version: name,
                blocks: name === "one" ? [{ kind: "code", text: "```html embed\n<b>crow</b>\n```", html: "" }] : [{ kind: "paragraph", text: "Second", html: "<p>Second</p>" }], comments: [] });
        },
    });
    let stop: (() => void) | undefined;
    try {
        const { mount } = await import(pagePath);
        const root = window.document.createElement("div");
        window.document.body.append(root);
        stop = mount(root, { api: "http://page-server/api/", page: "http://page-server/artifacts", desktop: { setContextProvider: () => {}, recordVisit: () => {} } });
        await new Promise((resolve) => setTimeout(resolve, 20));
        const old = root.querySelector(".artifacts-body");
        const frame = root.querySelector("iframe");
        expect(frame).not.toBeNull();
        expect(root.querySelector(".pb-wide iframe")).toBe(frame);
        (root.querySelector(".pb-add") as unknown as { click(): void }).click();
        const area = root.querySelector("textarea") as unknown as { value: string; dispatchEvent(event: unknown): void };
        area.value = "A comment";
        area.dispatchEvent(new window.Event("input"));
        const checkbox = root.querySelector('.pt-sendto input') as unknown as { checked: boolean; dispatchEvent(event: unknown): void };
        checkbox.checked = true;
        checkbox.dispatchEvent(new window.Event("change"));
        (root.querySelector("form") as unknown as { dispatchEvent(event: unknown): void }).dispatchEvent(new window.Event("submit", { cancelable: true }));
        await posted;
        const tabs = root.querySelectorAll('[role="tab"]');
        expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
        (tabs[1] as unknown as { click(): void } | undefined)?.click();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(window.location.search).toContain("artifact=two");
        expect(old?.isConnected).toBe(false);
        expect(frame?.isConnected).toBe(false);
        expect(root.querySelector("iframe")).toBeNull();
        expect(root.textContent).toContain("Second");
        expect(root.querySelectorAll('[role="tab"]')).toHaveLength(2);
        expect(root.querySelectorAll('[role="tab"]')[1]?.getAttribute("aria-selected")).toBe("true");
        const selectedBody = root.querySelector(".artifacts-body");
        resolvePost?.(Response.json({ comment: { id: "c1" }, sent: "not_found" }));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(old?.isConnected).toBe(false);
        expect(frame?.isConnected).toBe(false);
        expect(root.querySelector("iframe")).toBeNull();
        expect(root.querySelector(".artifacts-body")).toBe(selectedBody);
        expect(root.textContent).toContain("Second");
        expect(root.querySelectorAll('[role="tab"]')).toHaveLength(2);
        expect(root.querySelectorAll('[role="tab"]')[1]?.getAttribute("aria-selected")).toBe("true");
    } finally {
        stop?.();
        for (const [key, value] of previous) globals[key] = value;
        window.happyDOM.abort();
    }
});

test("artifact tabs keep focus and horizontal scroll through updates", async () => {
    await withTabPage(async ({ root, window, data, pollArtifact, pollTabs }) => {
        const strip = root.querySelector<HappyHTMLElement>(".artifacts-tabs")!;
        const tabs = root.querySelectorAll<HappyHTMLElement>('[role="tab"]');
        tabs[0]!.focus();
        tabs[0]!.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        expect(window.document.activeElement === tabs[1]).toBe(true);
        strip.scrollLeft = 42;

        data.version = "2";
        await pollArtifact();
        expect(root.querySelector(".artifacts-tabs") === strip).toBe(true);
        expect(strip.scrollLeft).toBe(42);
        expect(window.document.activeElement === tabs[1]).toBe(true);

        data.version = "3";
        data.text = "Changed body";
        await pollArtifact();
        expect(root.querySelector(".artifacts-tabs") === strip).toBe(true);
        expect(strip.scrollLeft).toBe(42);
        expect(window.document.activeElement === tabs[1]).toBe(true);

        data.tabs = [...data.tabs, { name: "three", title: "Three" }];
        await pollTabs();
        const newTabs = root.querySelectorAll<HappyHTMLElement>('[role="tab"]');
        expect(newTabs).toHaveLength(3);
        expect(window.document.activeElement === newTabs[1]).toBe(true);
        expect(newTabs[1]?.tabIndex).toBe(0);
    });
});

test("artifact selected tab scrolls inside the strip without scrolling the page", async () => {
    await withTabPage(async ({ root, window }) => {
        const strip = root.querySelector<HappyHTMLElement>(".artifacts-tabs")!;
        expect(strip.scrollLeft).toBe(170);
        expect(window.scrollY).toBe(0);
    }, true);
});

test("a session-only page opens its newest artifact and replaces the URL", async () => {
    const window = new Window({ url: "http://page-server/artifacts?session=s1" });
    const globals = globalThis as Record<string, unknown>;
    const previous = new Map<string, unknown>();
    for (const key of ["window", "document", "Node", "HTMLElement", "HTMLTextAreaElement", "KeyboardEvent", "localStorage", "CSS", "fetch"]) previous.set(key, globals[key]);
    let stop: (() => void) | undefined;
    try {
        Object.assign(globals, {
            window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
            HTMLTextAreaElement: window.HTMLTextAreaElement, KeyboardEvent: window.KeyboardEvent, localStorage: window.localStorage, CSS: window.CSS,
            fetch: async (input: string) => {
                const url = new URL(input, "http://page-server/");
                if (url.pathname.endsWith("session-tabs")) {
                    if (url.searchParams.has("newest")) expect(url.searchParams.get("newest")).toBe("1");
                    return Response.json({ total: 2, artifacts: [{ name: "one", title: "One" }, { name: "two", title: "Two" }], newest: "two" });
                }
                const name = url.searchParams.get("artifact");
                return Response.json({ sessionId: "s1", name, title: "Two", viewer: "Crow", exists: true, version: "1",
                    blocks: [{ kind: "paragraph", text: "Newest body", html: "<p>Newest body</p>" }], comments: [] });
            },
        });
        const { mount } = await import(pagePath);
        const root = window.document.createElement("div");
        window.document.body.append(root);
        stop = mount(root as unknown as HTMLElement, { api: "http://page-server/api/", page: "http://page-server/artifacts", desktop: { setContextProvider: () => {}, recordVisit: () => {} } });
        await new Promise((resolve) => setTimeout(resolve, 120));
        expect(window.location.search).toBe("?session=s1&artifact=two");
        expect(root.textContent).toContain("Newest body");
        expect(root.querySelectorAll('[role="tab"]')).toHaveLength(2);
        expect(root.querySelectorAll('[role="tab"]')[1]?.getAttribute("aria-selected")).toBe("true");
    } finally {
        stop?.();
        for (const [key, value] of previous) globals[key] = value;
        window.happyDOM.abort();
    }
});

test("a session-only page with no artifacts uses the existing empty text", async () => {
    const window = new Window({ url: "http://page-server/artifacts?session=s1" });
    const globals = globalThis as Record<string, unknown>;
    const previous = new Map<string, unknown>();
    for (const key of ["window", "document", "Node", "HTMLElement", "HTMLTextAreaElement", "KeyboardEvent", "localStorage", "CSS", "fetch"]) previous.set(key, globals[key]);
    let stop: (() => void) | undefined;
    try {
        Object.assign(globals, {
            window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
            HTMLTextAreaElement: window.HTMLTextAreaElement, KeyboardEvent: window.KeyboardEvent, localStorage: window.localStorage, CSS: window.CSS,
            fetch: async () => Response.json({ total: 0, artifacts: [] }),
        });
        const { mount } = await import(pagePath);
        const root = window.document.createElement("div");
        window.document.body.append(root);
        stop = mount(root as unknown as HTMLElement, { api: "http://page-server/api/", page: "http://page-server/artifacts", desktop: { setContextProvider: () => {}, recordVisit: () => {} } });
        await new Promise((resolve) => setTimeout(resolve, 40));
        expect(root.textContent).toContain("No artifacts yet. An artifact appears here when an agent writes one with artifact_write.");
        expect(window.location.search).toBe("?session=s1");
    } finally {
        stop?.();
        for (const [key, value] of previous) globals[key] = value;
        window.happyDOM.abort();
    }
});

test("a list that cannot load says so, then recovers on the next poll", async () => {
    for (const fail of [() => new Response("", { status: 500 }), () => { throw new TypeError("Failed to fetch"); }]) {
        let down = true;
        await withListPage("http://page-server/artifacts", () => down ? fail() : Response.json({ total: 0, limit: 200, artifacts: [] }), async ({ root, poll }) => {
            expect(root.textContent).toBe("Can't load artifacts right now.");
            down = false;
            await poll();
            expect(root.textContent).toContain("No artifacts yet.");
        });
    }
});

test("an open list stays on screen when a later request fails", async () => {
    let down = false;
    const listing = { total: 1, limit: 200, artifacts: [{ sessionId: "s1", name: "one", title: "One", updatedAt: "2026-01-01T00:00:00.000Z", openComments: 0 }] };
    await withListPage("http://page-server/artifacts", () => down ? new Response("", { status: 500 }) : Response.json(listing), async ({ root, poll }) => {
        down = true;
        await poll();
        expect(root.querySelectorAll(".artifacts-row")).toHaveLength(1);
        expect(root.textContent).not.toContain("Can't load");
    });
});

test("a session-only page that cannot load says so, then recovers on the next poll", async () => {
    let down = true;
    await withListPage("http://page-server/artifacts?session=s1", () => down ? new Response("", { status: 500 }) : Response.json({ total: 0, artifacts: [] }), async ({ root, poll }) => {
        expect(root.textContent).toBe("Can't load artifacts right now.");
        down = false;
        await poll();
        expect(root.textContent).toContain("No artifacts yet.");
    });
});

test("a page still waiting for its first answer says it is loading, and asks once", async () => {
    for (const url of ["http://page-server/artifacts", "http://page-server/artifacts?session=s1"]) {
        let asked = 0;
        await withListPage(url, () => {
            asked += 1;
            return new Promise<Response>(() => {});
        }, async ({ root, poll }) => {
            expect(root.textContent).toBe("Loading...");
            if (!url.includes("session=")) return;
            await poll();
            expect(asked).toBe(1);
        });
    }
});

test("a session with no artifacts stays on that line through a failure, then opens the first one written", async () => {
    let reply = () => Response.json({ total: 0, artifacts: [] });
    let written = false;
    await withListPage("http://page-server/artifacts?session=s1", () => reply(), async ({ root, window, poll }) => {
        expect(root.textContent).toContain("No artifacts yet.");
        reply = () => new Response("", { status: 500 });
        await poll();
        expect(root.textContent).toContain("No artifacts yet.");
        reply = () => {
            written = true;
            return Response.json({ total: 1, artifacts: [{ name: "one", title: "One" }], newest: "one",
                sessionId: "s1", name: "one", title: "One", viewer: "Crow", exists: true, version: "1", blocks: [], comments: [] });
        };
        await poll();
        expect(written).toBe(true);
        expect(window.location.search).toBe("?session=s1&artifact=one");
    });
});

test("an empty list left open shows an artifact once it is written", async () => {
    let artifacts: unknown[] = [];
    await withListPage("http://page-server/artifacts", () => Response.json({ total: artifacts.length, limit: 200, artifacts }), async ({ root, poll }) => {
        expect(root.textContent).toContain("No artifacts yet.");
        artifacts = [{ sessionId: "s1", name: "one", title: "One", updatedAt: new Date().toISOString(), openComments: 0 }];
        await poll();
        expect(root.textContent).toContain("One");
        expect(root.textContent).not.toContain("No artifacts yet.");
    });
});

async function withListPage(address: string, answer: () => Response | Promise<Response>, run: (fixture: { root: HappyHTMLElement; window: Window; poll: () => Promise<void> }) => Promise<void>): Promise<void> {
    const window = new Window({ url: address });
    const globals = globalThis as Record<string, unknown>;
    const previous = new Map<string, unknown>();
    for (const key of ["window", "document", "Node", "HTMLElement", "HTMLTextAreaElement", "KeyboardEvent", "localStorage", "CSS", "fetch"]) previous.set(key, globals[key]);
    const originalInterval = globalThis.setInterval;
    let tick: (() => void) | undefined;
    let stop: (() => void) | undefined;
    try {
        Object.assign(globals, {
            window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
            HTMLTextAreaElement: window.HTMLTextAreaElement, KeyboardEvent: window.KeyboardEvent, localStorage: window.localStorage, CSS: window.CSS,
            fetch: async () => answer(),
        });
        globalThis.setInterval = ((handler: () => void) => {
            tick = handler;
            return 0 as unknown as ReturnType<typeof setInterval>;
        }) as unknown as typeof setInterval;
        const { mount } = await import(pagePath);
        const root = window.document.createElement("div");
        window.document.body.append(root);
        stop = mount(root as unknown as HTMLElement, { api: "http://page-server/api/", page: "http://page-server/artifacts", desktop: { setContextProvider: () => {}, recordVisit: () => {} } });
        const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
        await settle();
        await run({ root, window, poll: async () => { tick?.(); await settle(); } });
    } finally {
        globalThis.setInterval = originalInterval;
        stop?.();
        for (const [key, value] of previous) globals[key] = value;
        window.happyDOM.abort();
    }
}

interface TabFixtureData {
    version: string;
    text: string;
    tabs: { name: string; title: string }[];
}

interface TabFixture {
    root: HappyHTMLElement;
    window: Window;
    data: TabFixtureData;
    pollArtifact: () => Promise<void>;
    pollTabs: () => Promise<void>;
}

async function withTabPage(run: (fixture: TabFixture) => Promise<void>, measure = false): Promise<void> {
    const window = new Window({ url: "http://page-server/artifacts?session=s1&artifact=one" });
    const globals = globalThis as Record<string, unknown>;
    const previous = new Map<string, unknown>();
    for (const key of ["window", "document", "Node", "HTMLElement", "HTMLTextAreaElement", "KeyboardEvent", "localStorage", "CSS", "fetch"]) previous.set(key, globals[key]);
    const data: TabFixtureData = { version: "1", text: "Body", tabs: [{ name: "one", title: "One" }, { name: "two", title: "Two" }] };
    const timers = new Map<number, () => void>();
    const originalInterval = globalThis.setInterval;
    let stop: (() => void) | undefined;
    try {
        Object.assign(globals, {
            window, document: window.document, Node: window.Node, HTMLElement: window.HTMLElement,
            HTMLTextAreaElement: window.HTMLTextAreaElement, KeyboardEvent: window.KeyboardEvent, localStorage: window.localStorage, CSS: window.CSS,
            fetch: async (input: string) => {
                const url = new URL(input, "http://page-server/");
                if (url.pathname.endsWith("session-tabs")) return Response.json({ total: data.tabs.length, artifacts: data.tabs });
                return Response.json({ sessionId: "s1", name: "one", title: "One", viewer: "Crow", exists: true, version: data.version,
                    blocks: [{ kind: "paragraph", text: data.text, html: `<p>${data.text}</p>` }], comments: [] });
            },
        });
        if (measure) {
            Object.defineProperty(window.HTMLElement.prototype, "clientWidth", { configurable: true, get() { return 120; } });
            window.HTMLElement.prototype.getBoundingClientRect = function () {
                const selected = this.getAttribute("aria-selected") === "true";
                const left = selected ? 250 : 10;
                const width = selected ? 50 : 120;
                return new window.DOMRect(left, 0, width, 20);
            };
        }
        globalThis.setInterval = ((handler: (...args: unknown[]) => void, delay?: number) => {
            if (typeof handler === "function" && delay !== undefined) timers.set(delay, handler as () => void);
            return 0 as unknown as ReturnType<typeof setInterval>;
        }) as typeof setInterval;
        const { mount } = await import(pagePath);
        const root = window.document.createElement("div");
        window.document.body.append(root);
        stop = mount(root as unknown as HTMLElement, { api: "http://page-server/api/", page: "http://page-server/artifacts", desktop: { setContextProvider: () => {}, recordVisit: () => {} } });
        globalThis.setInterval = originalInterval;
        await new Promise((resolve) => setTimeout(resolve, 20));
        const poll = async (delay: number): Promise<void> => {
            timers.get(delay)?.();
            await new Promise((resolve) => setTimeout(resolve, 20));
        };
        await run({ root, window, data, pollArtifact: () => poll(1000), pollTabs: () => poll(3000) });
    } finally {
        globalThis.setInterval = originalInterval;
        stop?.();
        for (const [key, value] of previous) globals[key] = value;
        window.happyDOM.abort();
    }
}
