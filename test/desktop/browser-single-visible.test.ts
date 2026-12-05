import { expect, test } from "bun:test";
import { visibleBrowserTab } from "../../clients/ui/src/browser/visibility.ts";
import { defaultLayout, type RegistrySnapshot } from "../../clients/ui/src/layout/model.ts";
import { reduceLayout } from "../../clients/ui/src/layout/reducer.ts";
import { resolveLayout } from "../../clients/ui/src/layout/resolve.ts";
import { CORE_CONTAINERS } from "../../clients/ui/src/registry/core.ts";

const browser = CORE_CONTAINERS.browser;
const registry: RegistrySnapshot = {
    containers: [{ id: browser, title: "Browser", icon: "browser", location: "rightPane" }],
    views: [{ id: "browser", title: "Browser", container: browser }],
};

test("single visible Browser follows selection across panes", () => {
    let state = defaultLayout();
    const open = (tab: string, area: "center" | "rightPane") => {
        state = reduceLayout(state, { type: "openTab", container: browser, tab, area }, registry);
    };
    const select = (tab: string) => {
        state = reduceLayout(state, { type: "activateTab", tab }, registry);
    };
    const shown = (rightVisible = true) => visibleBrowserTab(resolveLayout(state, registry), rightVisible);
    open("center-browser", "center");
    open("right-browser", "rightPane");
    expect(shown()).toBe("right-browser");
    select("center-browser");
    expect(state.panes.center.active).toBe("center-browser");
    expect(state.panes.rightPane.active).toBe("right-browser");
    expect(shown()).toBe("center-browser");
    select("right-browser");
    expect(shown()).toBe("right-browser");
    select("center-browser");
    expect(shown()).toBe("center-browser");
    select("right-browser");
    expect(shown(false)).toBe("center-browser");
    state = reduceLayout(state, { type: "closeTab", tab: "right-browser" }, registry);
    expect(shown()).toBe("center-browser");
});
