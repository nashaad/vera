import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import fixture from "../../extensions/discover/fixture.json";
import { DISCOVER_CHANNEL } from "../../extensions/discover/messages.ts";
import { parseFeed } from "../../extensions/discover/feed.ts";

const client = await Bun.file(new URL("../../extensions/discover/client.js", import.meta.url)).text();

function loadPage() {
    const window = new Window({ url: "http://localhost/#theme=" + encodeURIComponent(JSON.stringify({ bg: "#101010", text: "#eeeeee", scheme: "dark" })) });
    const sent: unknown[] = [];
    const parent = { postMessage: (message: unknown) => { sent.push(message); } };
    window.document.body.innerHTML = '<main id="root"></main>';
    (window as unknown as { discoverFeed: unknown }).discoverFeed = { posts: parseFeed(fixture) };
    const run = new Function("window", "document", "location", "parent", "URLSearchParams", client);
    run(window, window.document, window.location, parent, URLSearchParams);
    const message = (data: unknown): void => {
        const event = new window.MessageEvent("message", { data });
        Object.defineProperty(event, "source", { value: parent });
        window.dispatchEvent(event);
    };
    return { window, document: window.document, sent, message };
}

test("the page opens on the first pick and sends the post's model ids", () => {
    const { window, document, sent } = loadPage();
    expect(document.querySelector(".page-title")?.textContent).toBe("Discover");
    expect(document.querySelector(".badge")?.textContent).toBe("Extension");
    expect(document.querySelector(".post-title")?.textContent).toBe("Example comparison");
    expect(document.querySelector(".byline")?.textContent).toContain("posted Dec 5 by the Vera team");
    const picks = [...document.querySelectorAll(".pick")];
    expect(picks).toHaveLength(3);
    expect(picks[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(document.querySelector("svg.chart")).not.toBeNull();
    expect(document.querySelector("polyline.frontier")).not.toBeNull();
    expect(document.querySelector(".detail h3")?.textContent).toBe("Example model");
    expect(document.querySelectorAll(".earlier button")).toHaveLength(1);
    expect(document.documentElement.style.getPropertyValue("--discover-bg")).toBe("#101010");
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "post-models", models: ["example-model", "example-everyday", "example-quick"] });
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "select", model: "example-model", provider: "Example provider one" });
    window.close();
});

test("a pick reports its model and an earlier post reports the change", () => {
    const { window, document, sent } = loadPage();
    expect(sent).not.toContainEqual({ channel: DISCOVER_CHANNEL, type: "pick" });
    const picks = [...document.querySelectorAll(".pick")] as unknown as Array<{ click(): void }>;
    picks[1]?.click();
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "pick" });
    const earlier = document.querySelector(".earlier button") as unknown as { click(): void } | null;
    earlier?.click();
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "post" });
    window.close();
});

test("the chart draws every point and label at finite coordinates", () => {
    const { window, document } = loadPage();
    const circles = [...document.querySelectorAll("circle.point")];
    expect(circles).toHaveLength(3);
    for (const circle of circles) {
        expect(Number.isFinite(Number(circle.getAttribute("cx")))).toBe(true);
        expect(Number.isFinite(Number(circle.getAttribute("cy")))).toBe(true);
    }
    const labels = [...document.querySelectorAll("text.point-label")];
    expect(labels).toHaveLength(3);
    for (const label of labels) {
        expect(Number.isFinite(Number(label.getAttribute("x")))).toBe(true);
        expect(Number.isFinite(Number(label.getAttribute("y")))).toBe(true);
    }
    const frontier = document.querySelector("polyline.frontier")?.getAttribute("points") ?? "";
    expect(frontier.length).toBeGreaterThan(0);
    for (const pair of frontier.split(" ")) {
        const [x, y] = pair.split(",");
        expect(Number.isFinite(Number(x))).toBe(true);
        expect(Number.isFinite(Number(y))).toBe(true);
    }
    window.close();
});

test("a single point repeats no x tick label", () => {
    const { window, document } = loadPage();
    const earlier = document.querySelector(".earlier button") as unknown as { click(): void } | null;
    earlier?.click();
    const ticks = [...document.querySelectorAll("svg.chart text")]
        .filter((text) => text.getAttribute("text-anchor") === "middle")
        .map((text) => text.textContent);
    expect(ticks.length).toBeGreaterThan(0);
    expect(new Set(ticks).size).toBe(ticks.length);
    window.close();
});

test("the share banner sits in the page and controls sharing", () => {
    const { window, document, sent, message } = loadPage();
    expect(document.querySelector(".share")).toBeNull();
    message({ channel: DISCOVER_CHANNEL, type: "model-list", shared: false, models: [], onlyMine: false });
    const banner = document.querySelector(".share");
    expect(banner?.getAttribute("data-shared")).toBe("false");
    expect(banner?.textContent).toContain("Showing every model in the post.");
    (banner?.querySelector(".share-action") as unknown as { click(): void }).click();
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "request-model-list" });
    message({ channel: DISCOVER_CHANNEL, type: "model-list", shared: true, models: [{ model: "example-model", provider: "one" }], onlyMine: false });
    const sharedBanner = document.querySelector(".share");
    expect(sharedBanner?.getAttribute("data-shared")).toBe("true");
    expect(sharedBanner?.textContent).toContain("1 of 3 in this post are yours");
    const checkbox = sharedBanner?.querySelector('input[type="checkbox"]') as unknown as { checked: boolean; dispatchEvent(event: Event): boolean };
    checkbox.checked = true;
    checkbox.dispatchEvent(new window.Event("change") as unknown as Event);
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "only-mine", value: true });
    (document.querySelector(".share-text") as unknown as { click(): void }).click();
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "stop-sharing" });
    window.close();
});

test("a model list keeps the page selection and only-mine filters hollow models", () => {
    const { window, document, sent, message } = loadPage();
    const second = [...document.querySelectorAll(".pick")][1] as unknown as { click(): void } | undefined;
    second?.click();
    expect([...document.querySelectorAll(".pick")].map((pick) => pick.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    message({ channel: DISCOVER_CHANNEL, type: "model-list", shared: true, models: [{ model: "example-model", provider: "Example provider one" }], onlyMine: false });
    expect([...document.querySelectorAll(".pick")].map((pick) => pick.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    expect(document.querySelectorAll("circle.point.hollow")).toHaveLength(2);
    message({ channel: DISCOVER_CHANNEL, type: "model-list", shared: true, models: [{ model: "example-model", provider: "Example provider one" }], onlyMine: true });
    expect([...document.querySelectorAll(".pick")].map((pick) => pick.getAttribute("aria-pressed"))).toEqual(["true", "false", "false"]);
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "select", model: "example-model", provider: "Example provider one" });
    expect(document.querySelectorAll("circle.point")).toHaveLength(1);
    window.close();
});

test("another post resets the default pick and sends its own scope", () => {
    const { window, document, sent } = loadPage();
    const earlier = document.querySelector(".earlier button") as unknown as { click(): void } | null;
    earlier?.click();
    expect(document.querySelector(".post-title")?.textContent).toBe("Example earlier comparison");
    expect(document.querySelector(".pick")?.getAttribute("aria-pressed")).toBe("true");
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "post-models", models: ["example-earlier"] });
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "select", model: "example-earlier", provider: "Example provider one" });
    window.close();
});
