import { expect, test } from "bun:test";

import { FEEDBACK_EXTENSION_ID, isIncludedExtensionOn, PROJECTS_EXTENSION_ID } from "../../src/extensions/included-state.ts";

test("@core Feedback is off unless experimental.feedback is true, and the disabled list always wins", () => {
    expect(isIncludedExtensionOn(FEEDBACK_EXTENSION_ID, {})).toBe(false);
    expect(isIncludedExtensionOn(FEEDBACK_EXTENSION_ID, { experimental: {} })).toBe(false);
    expect(isIncludedExtensionOn(FEEDBACK_EXTENSION_ID, { experimental: { feedback: false } })).toBe(false);
    expect(isIncludedExtensionOn(FEEDBACK_EXTENSION_ID, { experimental: { feedback: true } })).toBe(true);
    expect(isIncludedExtensionOn(FEEDBACK_EXTENSION_ID, { experimental: { feedback: true }, disabled_included_extensions: [FEEDBACK_EXTENSION_ID] })).toBe(false);
});

test("Projects and other included extensions ignore the feedback flag", () => {
    expect(isIncludedExtensionOn(PROJECTS_EXTENSION_ID, {})).toBe(true);
    expect(isIncludedExtensionOn(PROJECTS_EXTENSION_ID, { experimental: { feedback: true } })).toBe(true);
    expect(isIncludedExtensionOn("vera.btw", { disabled_included_extensions: ["vera.projects"] })).toBe(true);
});
