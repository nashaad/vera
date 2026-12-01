import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";

import { MessageAllAction, MessageAllControl } from "../../clients/ui/src/pages/MessageAllControl.tsx";
import { Page } from "../../clients/ui/src/pages/Page.tsx";
import { MESSAGE_ALL_NO_RECIPIENTS } from "../../clients/ui/src/session/messageAll.ts";

const listAgents = async () => ({ agents: [] });

interface ControlState {
    readonly count: number | undefined;
    readonly open: boolean;
    readonly busy: boolean;
    readonly reason: string | undefined;
}

function renderWorkControls({ count, open, busy, reason }: ControlState): string {
    return renderToStaticMarkup(
        <Page title="Work" lede="Work subtitle" actions={<MessageAllAction
            count={count}
            open={open}
            busy={busy}
            unavailableReason={reason}
            reasonId="message-all-reason"
            onToggle={() => {}}
        />}>
            <MessageAllControl
                count={count}
                listAgents={listAgents}
                bridge={undefined}
                open={open}
                busy={busy}
                unavailableReason={reason}
                reasonId="message-all-reason"
                sending={{ current: busy }}
                setOpen={() => {}}
                setBusy={() => {}}
            />
            <div>Group by</div>
        </Page>,
    );
}

test("Work message all places its action in the heading and form below the subtitle", () => {
    const html = renderWorkControls({ count: 0, open: true, busy: false, reason: MESSAGE_ALL_NO_RECIPIENTS });
    expect(html.indexOf("Message all</button>")).toBeLessThan(html.indexOf("Work subtitle"));
    expect(html.indexOf("Work subtitle")).toBeLessThan(html.indexOf(MESSAGE_ALL_NO_RECIPIENTS));
    expect(html.indexOf(MESSAGE_ALL_NO_RECIPIENTS)).toBeLessThan(html.indexOf('class="message-all-form"'));
    expect(html.indexOf('class="message-all-form"')).toBeLessThan(html.indexOf("Group by"));
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-describedby="message-all-reason"');
    expect(html).toContain('id="message-all-reason"');
    expect(html.indexOf(">Send</button>")).toBeLessThan(html.indexOf(">Cancel</button>"));
});

test("@core message all control waits for the count and explains when there are no recipients", () => {
    const loading = renderWorkControls({ count: undefined, open: false, busy: false, reason: undefined });
    expect(loading).toMatch(/<button[^>]*disabled[^>]*>Message all<\/button>/);
    expect(loading).not.toContain(MESSAGE_ALL_NO_RECIPIENTS);
    expect(loading).not.toContain("aria-describedby");
    expect(loading).toContain('class="message-all"');
    expect(loading).not.toContain('class="message-all-form"');

    const empty = renderWorkControls({ count: 0, open: false, busy: false, reason: MESSAGE_ALL_NO_RECIPIENTS });
    expect(MESSAGE_ALL_NO_RECIPIENTS).toBe("No open sessions to message.");
    expect(empty).toMatch(/<button[^>]*disabled[^>]*>Message all<\/button>/);
    expect(empty).toContain(MESSAGE_ALL_NO_RECIPIENTS);
    expect(empty).toContain('aria-describedby="message-all-reason"');
});

test("Work renders enabled close controls while count is loading or empty", () => {
    for (const state of [
        { count: undefined, open: true, busy: false, reason: undefined },
        { count: 0, open: true, busy: false, reason: MESSAGE_ALL_NO_RECIPIENTS },
    ]) {
        const html = renderWorkControls(state);
        expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Message all<\/button>/);
        expect(html).toMatch(/<button[^>]*disabled[^>]*>Send<\/button>/);
        expect(html).toMatch(/<button(?![^>]*disabled)[^>]*>Cancel<\/button>/);
    }
    const busy = renderWorkControls({ count: 1, open: true, busy: true, reason: undefined });
    expect(busy).toMatch(/<button[^>]*disabled[^>]*>Message all<\/button>/);
    expect(busy).toMatch(/<button[^>]*disabled[^>]*>Send<\/button>/);
    expect(busy).toMatch(/<button[^>]*disabled[^>]*>Cancel<\/button>/);
    expect(busy).toMatch(/<textarea[^>]*disabled/);
});

test("Work message all styles provide full width, spacing and disabled Send", () => {
    const form = readFileSync(new URL("../../clients/ui/src/styles/message-all.css", import.meta.url), "utf8");
    const pages = readFileSync(new URL("../../clients/ui/src/styles/pages.css", import.meta.url), "utf8");
    expect(form).toMatch(/\.message-all-form\s*\{[^}]*width:\s*100%/s);
    expect(form).toMatch(/\.message-all-actions\s*\{[^}]*display:\s*flex/s);
    expect(form).toMatch(/\.message-all-form \.solid-btn:disabled\s*\{[^}]*background:/s);
    expect(pages).toMatch(/\.work-grouping\s*\{[^}]*margin-bottom:/s);
    expect(pages.match(/\.page-head\s*\{/g)).toHaveLength(1);
    expect(pages.match(/\.page-head \.page-title\s*\{/g)).toHaveLength(1);
});
