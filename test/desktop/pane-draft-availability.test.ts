import { expect, test } from "bun:test";

import { paneDraftAvailable } from "../../clients/ui/src/workbench/pane-draft.ts";

test("a moved page reports the opposite visible Chat as a draft destination", () => {
    expect(paneDraftAvailable("center", "extension", true, true)).toBe(true);
    expect(paneDraftAvailable("center", "extension", false, true)).toBe(false);
    expect(paneDraftAvailable("center", "extension", true, false)).toBe(false);
    expect(paneDraftAvailable("rightPane", "session", true, false)).toBe(true);
    expect(paneDraftAvailable("rightPane", "home", true, false)).toBe(true);
    expect(paneDraftAvailable("rightPane", "settings", true, false)).toBe(false);
});
