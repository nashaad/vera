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

function modelList(models: readonly { readonly model: string; readonly provider: string; readonly providerName?: string }[]) {
    return { channel: DISCOVER_CHANNEL, type: "model-list", models };
}

test("the page opens on the first pick and sends it", () => {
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
    expect(document.querySelector("span.legend")?.textContent).toBe("Pareto frontier");
    expect(document.querySelector(".detail h3")?.textContent).toBe("Example model");
    expect(document.querySelectorAll(".earlier button")).toHaveLength(1);
    expect(document.documentElement.style.getPropertyValue("--discover-bg")).toBe("#101010");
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

test("the frontier joins the best score at every price and ends on the highest score", () => {
    const { window, document } = loadPage();
    const pairs = (document.querySelector("polyline.frontier")?.getAttribute("points") ?? "")
        .split(" ").filter(Boolean).map((pair) => pair.split(",").map(Number));
    expect(pairs.length).toBeGreaterThan(1);
    for (let index = 1; index < pairs.length; index += 1) {
        expect(pairs[index]![0]!).toBeGreaterThan(pairs[index - 1]![0]!);
        expect(pairs[index]![1]!).toBeLessThan(pairs[index - 1]![1]!);
    }
    const circles = [...document.querySelectorAll("circle.point")];
    const scores = circles.map((circle) => Number(/score (\d+)/.exec(circle.getAttribute("aria-label") ?? "")?.[1]));
    const best = circles[scores.indexOf(Math.max(...scores))];
    expect(Math.abs(pairs[pairs.length - 1]![1]! - Number(best?.getAttribute("cy")))).toBeLessThan(0.11);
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

test("a model list marks the models this device has and hides the filter until it arrives", () => {
    const { window, document, message } = loadPage();
    expect(document.querySelector(".only-mine")).toBeNull();
    message(modelList([{ model: "example-model", provider: "Example provider one" }]));
    expect(document.querySelector(".only-mine")?.textContent).toContain("Only models I have");
    expect(document.querySelectorAll("circle.point.hollow")).toHaveLength(2);
    expect(document.querySelectorAll("circle.point")).toHaveLength(3);
    expect(document.querySelector("polyline.frontier")).not.toBeNull();
    window.close();
});

test("only models I have filters the chart locally and moves the selection", () => {
    const { window, document, sent, message } = loadPage();
    const second = [...document.querySelectorAll(".pick")][1] as unknown as { click(): void } | undefined;
    second?.click();
    expect([...document.querySelectorAll(".pick")].map((pick) => pick.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    message(modelList([{ model: "example-model", provider: "Example provider one" }]));
    expect([...document.querySelectorAll(".pick")].map((pick) => pick.getAttribute("aria-pressed"))).toEqual(["false", "true", "false"]);
    expect(document.querySelectorAll("circle.point.hollow")).toHaveLength(2);
    const checkbox = document.querySelector('.only-mine input[type="checkbox"]') as unknown as { checked: boolean; dispatchEvent(event: Event): boolean };
    checkbox.checked = true;
    checkbox.dispatchEvent(new window.Event("change") as unknown as Event);
    expect([...document.querySelectorAll(".pick")].map((pick) => pick.getAttribute("aria-pressed"))).toEqual(["true"]);
    expect([...document.querySelectorAll(".pick-avail")].map((node) => node.textContent)).toEqual(["You have this via Example provider one"]);
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "select", model: "example-model", provider: "Example provider one" });
    expect(document.querySelectorAll("circle.point")).toHaveLength(1);
    window.close();
});

test("another post resets the default pick and reports its own selection", () => {
    const { window, document, sent } = loadPage();
    const earlier = document.querySelector(".earlier button") as unknown as { click(): void } | null;
    earlier?.click();
    expect(document.querySelector(".post-title")?.textContent).toBe("Example earlier comparison");
    expect(document.querySelector(".pick")?.getAttribute("aria-pressed")).toBe("true");
    expect(sent).toContainEqual({ channel: DISCOVER_CHANNEL, type: "select", model: "example-earlier", provider: "Example provider one" });
    window.close();
});
