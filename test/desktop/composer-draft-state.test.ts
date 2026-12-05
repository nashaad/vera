import { expect, test } from "bun:test";

import { composerDraft, discardComposerDraft } from "../../clients/ui/src/composer/draft-state.ts";

test("@core drafts survive remount for one tab and stay separate for shared sessions", () => {
    const first = composerDraft("draft.tab.1", "agent");
    const second = composerDraft("draft.tab.2", "agent");
    try {
        first.set("text", "one", "");
        second.set("text", "two", "");
        expect(composerDraft("draft.tab.1", "agent").get("text", "")).toBe("one");
        expect(composerDraft("draft.tab.2", "agent").get("text", "")).toBe("two");
        first.set("files", ["/first.txt"], [] as string[]);
        expect(composerDraft("draft.tab.1", "agent").get("files", [] as string[])).toEqual(["/first.txt"]);
    } finally {
        discardComposerDraft("draft.tab.1");
        discardComposerDraft("draft.tab.2");
    }
});

test("@core closing or retargeting a tab discards state and ignores late updates", () => {
    const old = composerDraft("draft.tab", "old");
    old.set("text", "secret", "");
    const next = composerDraft("draft.tab", "new");
    old.set("text", "late reply", "");
    expect(next.get("text", "")).toBe("");
    next.set("text", "new draft", "");
    discardComposerDraft("draft.tab");
    next.set("text", "late update", "");
    const reopened = composerDraft("draft.tab", "new");
    expect(reopened.get("text", "")).toBe("");
    discardComposerDraft("draft.tab");
});

test("a pending operation can update retained state after the view detaches", () => {
    const state = composerDraft("draft.pending", "agent");
    const changes: string[] = [];
    const unsubscribe = state.subscribe(() => changes.push(state.get("text", "")));
    state.set("text", "draft", "");
    unsubscribe();
    state.set("text", (current) => `${current} and attachment`, "");
    expect(changes).toEqual(["draft"]);
    expect(composerDraft("draft.pending", "agent").get("text", "")).toBe("draft and attachment");
    discardComposerDraft("draft.pending");
});
