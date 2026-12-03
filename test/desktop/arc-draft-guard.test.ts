import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ArcDraftWarning } from "../../clients/ui/src/pages/arc/ArcDraftWarning.tsx";
import { arcDraftIsDirty, discardArcDraft, guardArcUnload, notifyArcDraft, registerArcDraft, subscribeArcDraft } from "../../clients/ui/src/pages/arc/draft-guard.ts";
import { arcNavigationNeedsWarning } from "../../clients/ui/src/pages/arc/guard-navigation.ts";
import { INITIAL_ROUTER, reduceRouter } from "../../clients/ui/src/pages/routes.ts";

test("@core dirty Arc drafts guard navigation and window unload until confirmed", () => {
    let dirty = true;
    let saving = false;
    let notices = 0;
    const unsubscribe = subscribeArcDraft(() => { notices++; });
    const release = registerArcDraft({ isDirty: () => dirty, isSaving: () => saving, discard: () => { dirty = false; } });
    const task = { kind: "arcTask", taskId: "one" } as const;
    const state = reduceRouter(INITIAL_ROUTER, { type: "navigate", route: task });
    expect(arcNavigationNeedsWarning(state, reduceRouter(state, { type: "navigate", route: task }))).toBe(false);
    expect(arcNavigationNeedsWarning(state, reduceRouter(state, { type: "navigate", route: { kind: "arcTasks" } }))).toBe(true);
    expect(arcNavigationNeedsWarning(state, reduceRouter(state, { type: "back" }))).toBe(true);

    let prevented = false;
    const event = { returnValue: "value", preventDefault: () => { prevented = true; } } as unknown as BeforeUnloadEvent;
    expect(guardArcUnload(event)).toBe(true);
    expect(prevented).toBe(true);
    expect(event.returnValue).toBe("");

    saving = true;
    notifyArcDraft();
    expect(discardArcDraft()).toBe(false);
    expect(arcDraftIsDirty()).toBe(true);
    saving = false;
    expect(discardArcDraft()).toBe(true);
    expect(arcDraftIsDirty()).toBe(false);
    expect(arcNavigationNeedsWarning(state, reduceRouter(state, { type: "back" }))).toBe(false);
    expect(guardArcUnload(event)).toBe(false);
    release();
    unsubscribe();
    expect(notices).toBeGreaterThan(0);
});

test("draft warning explains the choice and prevents discard while saving", () => {
    const release = registerArcDraft({ isDirty: () => true, isSaving: () => true, discard: () => {} });
    const html = renderToStaticMarkup(createElement(ArcDraftWarning, { title: "Leave task?", onCancel: () => {}, onDiscard: () => {} }));
    expect(html).toContain("unsaved changes");
    expect(html).toContain("Keep editing");
    expect(html).toContain("Wait for the save to finish");
    expect(html).toMatch(/disabled=\"\"[^>]*>Discard changes/);
    release();
});

test("draft warning traps focus and restores the editor or opening control", async () => {
    const window = new Window({ url: "https://example.test/" });
    const globals = {
        window, document: window.document, navigator: window.navigator, Node: window.Node,
        HTMLElement: window.HTMLElement, getComputedStyle: window.getComputedStyle.bind(window),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    const previous = new Map<string, PropertyDescriptor | undefined>();
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const { createRoot } = await import("react-dom/client");
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    function Fixture() {
        const [open, setOpen] = useState(false);
        return createElement("div", null,
            createElement("textarea", { "aria-label": "Task body" }),
            createElement("button", { onClick: () => setOpen(true) }, "Leave"),
            open ? createElement(ArcDraftWarning, {
                title: "Leave task?",
                onCancel: () => setOpen(false),
                onDiscard: () => setOpen(false),
            }) : null,
        );
    }
    try {
        await act(async () => root.render(createElement(Fixture)));
        const open = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Leave")!;
        const editor = container.querySelector("textarea")!;
        open.focus();
        await act(async () => open.click());
        const close = container.querySelector('button[aria-label="Close"]') as typeof open;
        const keep = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Keep editing")!;
        const discard = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Discard changes")!;
        expect(window.document.activeElement).toBe(keep);
        close.focus();
        await act(async () => close.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true })));
        expect(window.document.activeElement).toBe(discard);
        await act(async () => discard.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
        expect(window.document.activeElement).toBe(close);
        await act(async () => close.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })));
        expect(container.querySelector('[role="dialog"]')).toBeNull();
        expect(window.document.activeElement).toBe(editor);
        open.focus();
        await act(async () => open.click());
        await act(async () => (container.querySelector('button[aria-label="Close"]') as typeof open).click());
        expect(window.document.activeElement).toBe(open);
        await act(async () => open.click());
        await act(async () => Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Discard changes")!.click());
        expect(window.document.activeElement).toBe(open);

        const focus = window.HTMLElement.prototype.focus;
        let skippedAutofocus = false;
        window.HTMLElement.prototype.focus = function () {
            if (!skippedAutofocus && this.textContent === "Keep editing") {
                skippedAutofocus = true;
                return;
            }
            focus.call(this);
        };
        try {
            open.focus();
            await act(async () => {
                open.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
                open.click();
            });
            const initial = Array.from(container.querySelectorAll("button")).find((button) => button.textContent === "Keep editing")!;
            expect(skippedAutofocus).toBe(true);
            expect(window.document.activeElement === initial).toBe(true);
        } finally {
            window.HTMLElement.prototype.focus = focus;
        }
    } finally {
        await act(async () => root.unmount());
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
