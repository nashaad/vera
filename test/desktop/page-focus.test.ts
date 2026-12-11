import { describe, expect, test } from "bun:test";

import { pageFocusEnded, setPageFocus } from "../../clients/ui/src/views/page-focus.ts";
import type { WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";

function workbench(visible: { sidebar: boolean; rightPane: boolean }): WorkbenchApi {
    return {
        layout: {
            locations: {
                sidebar: { get visible() { return visible.sidebar; } },
                rightPane: { get visible() { return visible.rightPane; } },
            },
            panes: { rightPane: { tabs: [] } },
        },
        dispatch(action: { location: "sidebar" | "rightPane"; visible: boolean }) {
            visible[action.location] = action.visible;
        },
    } as unknown as WorkbenchApi;
}

describe("page focus", () => {
    test("ends once when the user shows a sidebar the mode hid", () => {
        const state = { sidebar: true, rightPane: true };
        const api = workbench(state);
        setPageFocus(api, undefined, true);
        expect(pageFocusEnded(api)).toBe(false);
        state.sidebar = true;
        expect(pageFocusEnded(api)).toBe(true);
        expect(pageFocusEnded(api)).toBe(false);
        setPageFocus(api, undefined, false);
    });

    test("does not end while everything it hid stays hidden", () => {
        const state = { sidebar: true, rightPane: false };
        const api = workbench(state);
        setPageFocus(api, undefined, true);
        expect(pageFocusEnded(api)).toBe(false);
        setPageFocus(api, undefined, false);
    });
});
