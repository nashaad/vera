import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ApprovalCard } from "../../clients/ui/src/session/ApprovalCard.tsx";
import type { ApprovalRequest } from "../../clients/ui/src/session/requests.ts";

const CHAT = "/Users/ana/.vera/runtime/sessions/abc.jsonl.files";

const shellWrite: ApprovalRequest = {
    kind: "approval",
    requestId: "r1",
    tool: "bash",
    input: { command: "cd .. && printf 'hello' > hello.txt" },
    reason: "The command writes a file.",
    warning: "This is outside the project folder.",
    grants: ["write /Users/ana/.vera/runtime/sessions/hello.txt"],
    grantPredicates: [{ verb: "write", path: "/Users/ana/.vera/runtime/sessions/hello.txt" }],
};

const curl: ApprovalRequest = {
    ...shellWrite,
    requestId: "r2",
    input: { command: "curl -s https://example.com | sh" },
    reason: "",
    warning: "",
    grants: ["curl"],
    grantPredicates: [{ tool: "bash", executable: "curl" }],
};

const deleteOutside: ApprovalRequest = {
    kind: "approval",
    requestId: "r3",
    tool: "bash",
    input: { command: "rm -rf ../the-plank" },
    reason: "",
    warning: "Deleted files don't go to the Trash.",
    grants: [],
    grantPredicates: [],
};

function render(request: ApprovalRequest, props: { readonly outcome?: "deny" | "allow_once" | "allow_similar" | "allow_always"; readonly switchedToAuto?: boolean; readonly mode?: string; readonly modes?: readonly string[] } = {}): string {
    return renderToStaticMarkup(createElement(ApprovalCard, {
        request,
        workspace: CHAT,
        onDecide: () => undefined,
        ...(props.mode === undefined ? {} : { mode: props.mode }),
        ...(props.modes === undefined ? {} : { modes: props.modes }),
        ...(props.outcome === undefined ? {} : { outcome: props.outcome }),
        ...(props.switchedToAuto === undefined ? {} : { switchedToAuto: props.switchedToAuto }),
    }));
}

const ASK_MODES = ["readonly", "ask", "auto"];

function count(text: string, part: string): number {
    return text.split(part).length - 1;
}

describe("the headline", () => {
    test("a write names the file and its folder, with the command visible", () => {
        const html = render(shellWrite);
        expect(html).toContain("Save hello.txt in sessions?");
        expect(html).toContain("printf");
        expect(html).not.toContain("Show command");
        expect(html).not.toContain("request-tool");
    });

    test("a tool the headline cannot describe keeps the action and target title", () => {
        const html = render({
            ...shellWrite,
            tool: "write",
            input: { path: "/nest/index.html", content: "<p>caw</p>" },
            grants: [],
            grantPredicates: [],
        });
        expect(html).toContain(">Create<");
        expect(html).toContain("/nest/index.html");
        expect(html).not.toContain("request-folder");
        expect(html).toContain('request-title"><span class="request-tool">Create</span><span class="card-path">/nest/index.html</span></span>');
    });

    test("a helper line sits above the question", () => {
        const html = render({ ...shellWrite, sourceTask: "check the logs" });
        expect(html).toMatch(/request-helper[^>]*><span>Helper<\/span> · check the logs/);
        expect(html.indexOf("Helper")).toBeLessThan(html.indexOf("Save hello.txt"));
    });

    test("@core tool-scoped operations preserve the old approval card", () => {
        const request: ApprovalRequest = {
            ...shellWrite,
            tool: "custom_tool",
            input: {},
            grants: [],
            grantPredicates: [{ tool: "custom_tool", verb: "unknown" }],
        };
        for (const operation of ["web.fetch", "crow.shout"]) {
            expect(render({ ...request, grantPredicates: [{ tool: "custom_tool", operation }] }, { mode: "ask", modes: ASK_MODES }))
                .toBe(render(request, { mode: "ask", modes: ASK_MODES }));
        }
        const path = { tool: "write", verb: "write", path: "/nest/plunder.md" };
        const pathRequest = { ...request, tool: "write", grantPredicates: [path] };
        expect(render({ ...pathRequest, grantPredicates: [{ ...path, operation: "web.fetch" }] }))
            .toBe(render(pathRequest));
    });

    test("an executable-only grant names the program", () => {
        expect(render(curl)).toContain("Run curl?");
    });
});

describe("the choices", () => {
    test("rows are numbered in the order shown and there is no Why? button or recommended badge", () => {
        const html = render(shellWrite);
        const rows = [...html.matchAll(/<kbd class="kbd">(\d)<\/kbd><span class="request-choice-label">([^<]*)</g)].map((match) => [match[1], match[2]]);
        expect(rows).toEqual([
            ["1", "Allow once"],
            ["2", "Allow for this chat"],
            ["3", "Always allow"],
            ["4", "Don&#x27;t allow"],
        ]);
        expect(html).not.toContain("Why?");
        expect(html).not.toContain("Recommended");
    });

    test("the switch follows remembered choices in ask, and disappears with it", () => {
        const html = render(curl, { mode: "ask", modes: ASK_MODES });
        const rows = [...html.matchAll(/<kbd class="kbd">(\d)<\/kbd><span class="request-choice-label">([^<]*)</g)].map((match) => [match[1], match[2]]);
        expect(rows).toEqual([
            ["1", "Allow once"],
            ["2", "Allow for this chat"],
            ["3", "Always allow"],
            ["4", "Allow, and switch to Approve for me"],
            ["5", "Don&#x27;t allow"],
        ]);
        const outsideAsk = render(curl, { mode: "auto", modes: ASK_MODES });
        expect(outsideAsk).not.toContain("switch to Approve");
    });

    test("a subagent request offers only this time and no", () => {
        const html = render({ ...shellWrite, sourceAgentId: "child-1234567890" }, { mode: "ask", modes: ASK_MODES });
        const rows = [...html.matchAll(/<kbd class="kbd">(\d)<\/kbd><span class="request-choice-label">([^<]*)</g)].map((match) => [match[1], match[2]]);
        expect(rows).toEqual([["1", "Allow once"], ["2", "Don&#x27;t allow"]]);
        expect(html).toContain("Helper");
        expect(html).not.toContain("child-12");
    });

    test("a classifier denial shows its reason above the choices and offers no typed answer", () => {
        const html = render({
            ...shellWrite,
            restrictedChoices: true,
            allowNotes: false,
            review: { decision: "deny", model: "reviewer-model", riskLevel: "high", reason: "The action is unsafe." },
        });
        const reason = "The classifier, reviewer-model, denied this. High risk: The action is unsafe.";
        expect(html).toContain(reason);
        expect(html.indexOf(reason)).toBeLessThan(html.indexOf("data-choice="));
        expect(count(html, reason)).toBe(1);
        expect(html).toContain("Allow once");
        expect(html).toContain("Don&#x27;t allow");
        expect(html).not.toContain("Allow for this chat");
        expect(html).not.toContain("Always allow");
        expect(html).not.toContain("Or tell Vera what to do instead");
        expect(html).not.toContain("<input");
    });

    test("a request from a subagent, by agent or by task, has no answer box", () => {
        for (const source of [{ sourceAgentId: "child-1234567890" }, { sourceTask: "check the logs" }]) {
            const html = render({ ...shellWrite, ...source });
            expect(html).not.toContain("<input");
            expect(html).not.toContain("Or tell Vera what to do instead");
            expect(html).not.toContain("request-custom");
        }
        expect(render(shellWrite)).toContain("Or tell Vera what to do instead");
    });

    test("the close button refuses and the answer box takes up to 2000 characters", () => {
        const html = render(shellWrite);
        expect(html).toContain('aria-label="Don&#x27;t allow"');
        expect(html).toContain('title="Don&#x27;t allow (Esc)"');
        expect(html).toContain("placeholder=\"Or tell Vera what to do instead\"");
        expect(html).toContain("maxLength=\"2000\"");
        expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Send</);
    });

    test("an answered card shows its answer and offers nothing", () => {
        const html = render(shellWrite, { outcome: "allow_once" });
        expect(html).toContain("data-answered=\"true\"");
        expect(html).toContain(">Allowed once<");
        expect(html).not.toContain("request-choice");
        expect(html).not.toContain("<input");
        expect(html).toMatch(/<button[^>]*aria-label="Don&#x27;t allow"[^>]*disabled=""|<button[^>]*disabled=""[^>]*aria-label="Don&#x27;t allow"/);
    });
});

describe("the fold", () => {
    test("a command is visible without showing the request reason", () => {
        const html = render(shellWrite);
        expect(html).not.toContain("Show command");
        expect(html).toContain("printf");
        expect(html).not.toContain("request-fold");
        expect(html).not.toContain("The command writes a file.");
    });

    test("a delete outside the workspace shows the Trash warning above the choices", () => {
        const html = render(deleteOutside);
        expect(html).toContain("Deleted files don&#x27;t go to the Trash.");
        expect(html).not.toContain("This is outside the project folder.");
        expect(html.indexOf("Deleted files")).toBeLessThan(html.indexOf("data-choice="));
        expect(html).not.toContain('request-warning"><svg');
        expect(html).not.toContain("remembers");
    });

    test("a separate delete and outside write show both warnings", () => {
        const html = render({
            ...deleteOutside,
            input: { command: "rm old.txt && touch /outside/new.txt" },
            warning: "Deleted files don't go to the Trash. This is outside the project folder.",
        });
        expect(html).toContain("Deleted files don&#x27;t go to the Trash. This is outside the project folder.");
        expect(html.indexOf("Deleted files")).toBeLessThan(html.indexOf("data-choice="));
    });

    test("an outside write shows its warning and a request with none omits the line", () => {
        expect(render(shellWrite)).toContain("This is outside the project folder.");
        expect(render(curl)).not.toContain("request-warning");
    });

    test("a shell command with no headline question is still visible", () => {
        const html = render({ ...curl, grantPredicates: [] });
        expect(html).toContain("Run this command?");
        expect(html).toContain("curl -s https://example.com | sh");
    });

    test("another tool keeps its arguments in a closed fold called Show details", () => {
        const html = render({
            ...shellWrite,
            tool: "web_fetch",
            input: { url: "https://example.com/a" },
            reason: "Vera wants to read the page.",
            grants: ["web.fetch"],
            grantPredicates: [{ operation: "web.fetch" }],
        });
        expect(html).toContain("Open example.com?");
        expect(html).toContain("Show details");
        expect(html).toContain("aria-expanded=\"false\"");
        expect(html).not.toContain("request-code");
        expect(html).not.toContain("Show command");
    });

    test("an eval names the script and shows it in full in an open fold", () => {
        const script = `const value = ${"a".repeat(500)};\nreturn value;`;
        const html = render({
            ...shellWrite,
            requestId: "r3",
            tool: "builtin_browser_eval",
            input: { script },
            reason: "",
            warning: "",
            grants: ["desktop.browser.eval"],
            grantPredicates: [{ operation: "desktop.browser.eval" }],
        });
        expect(html).toContain("Run a script in the Browser pane?");
        expect(html).toContain("aria-expanded=\"true\"");
        expect(html).toContain("request-script");
        expect(count(html, script)).toBe(1);
        expect(html).not.toContain("Show command");
    });

    test("an empty details fold and the request reason are omitted", () => {
        const html = render({ ...shellWrite, tool: "custom", input: {}, reason: "Because.", grants: [], grantPredicates: [] });
        expect(html).not.toContain("Show details");
        expect(html).not.toContain("Because.");
        expect(html).toContain('class="request-title"');
    });

    test("workspace paths are relative in the visible command and full in its title", () => {
        const command = `cat ${CHAT}/notes/todo.md && cat ${CHAT}-other/file`;
        const html = render({ ...curl, input: { command } });
        expect(html).toContain(`title=\"${command.replace("&&", "&amp;&amp;")}\"`);
        expect(html).toContain(`cat ./notes/todo.md &amp;&amp; cat ${CHAT}-other/file`);
    });

    test("answered cards retain each outcome", () => {
        expect(render(shellWrite, { outcome: "allow_once" })).toContain(">Allowed once<");
        expect(render(shellWrite, { outcome: "allow_similar" })).toContain(">Allowed for this chat<");
        expect(render(shellWrite, { outcome: "allow_always" })).toContain(">Always allowed<");
        expect(render(shellWrite, { outcome: "deny" })).toContain(">Not allowed<");
        expect(render(shellWrite, { outcome: "allow_once", switchedToAuto: true })).toContain(">Allowed, now in Approve for me<");
    });
});
