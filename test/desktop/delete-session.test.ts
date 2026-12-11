import { expect, test } from "bun:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DeleteSessionSheet, deleteSessionAction, deleteSessionBody } from "../../clients/ui/src/session/DeleteSessionSheet.tsx";

const target = { agentId: "gull-4", title: "Gull rock", workspace: "/nests/south", chat: false, working: false };
const working = { ...target, working: true };

test("@core the delete confirmation names the chat and says it moves to the Trash", () => {
    const html = renderToStaticMarkup(createElement(DeleteSessionSheet, {
        request: { target, busy: false, confirm: () => {} },
        onCancel: () => {},
        onConfirm: () => {},
    }));
    expect(html).toContain("Move Gull rock to Trash?");
    expect(html).toContain("The conversation and its saved images can be recovered from the system Trash.");
    expect(html).toContain(">Cancel</button>");
    expect(html).toContain("class=\"button-primary session-sheet-action\">Move to Trash</button>");
});

test("@core a working session's confirmation warns and offers to stop it first", () => {
    const html = renderToStaticMarkup(createElement(DeleteSessionSheet, {
        request: { target: working, busy: true, confirm: () => {} },
        onCancel: () => {},
        onConfirm: () => {},
    }));
    expect(html).toContain("Move Gull rock to Trash?");
    expect(html).toContain("The conversation is still working. Moving it to the Trash stops it first.");
    expect(html).toContain(">Stop and move to Trash</button>");
});

test("@core an open idle session's confirmation says it closes first", () => {
    const html = renderToStaticMarkup(createElement(DeleteSessionSheet, {
        request: { target, busy: true, confirm: () => {} },
        onCancel: () => {},
        onConfirm: () => {},
    }));
    expect(html).toContain("The conversation is open in Vera and still in use. Moving it to the Trash closes it first.");
    expect(html).toContain(">Close and move to Trash</button>");
});

test("@core the delete confirmation's buttons cancel and confirm", () => {
    let cancelled = 0;
    let confirmed = 0;
    interface ButtonProps { onClick: () => void }
    interface FooterProps { children: readonly ReactElement<ButtonProps>[] }
    interface SheetProps { foot: ReactElement<FooterProps> }
    const sheet = DeleteSessionSheet({
        request: { target, busy: false, confirm: () => {} },
        onCancel: () => { cancelled += 1; },
        onConfirm: () => { confirmed += 1; },
    }) as ReactElement<SheetProps>;
    const buttons = sheet.props.foot.props.children;
    buttons[0]?.props.onClick();
    expect(cancelled).toBe(1);
    expect(confirmed).toBe(0);
    buttons[1]?.props.onClick();
    expect(cancelled).toBe(1);
    expect(confirmed).toBe(1);
});

test("@core the delete body and action change with the session's state", () => {
    expect(deleteSessionBody(false, false)).toBe("The conversation and its saved images can be recovered from the system Trash.");
    expect(deleteSessionBody(true, true)).toBe("The conversation is still working. Moving it to the Trash stops it first.");
    expect(deleteSessionBody(true, false)).toBe("The conversation is open in Vera and still in use. Moving it to the Trash closes it first.");
    expect(deleteSessionAction(false, false)).toBe("Move to Trash");
    expect(deleteSessionAction(true, true)).toBe("Stop and move to Trash");
    expect(deleteSessionAction(true, false)).toBe("Close and move to Trash");
});
