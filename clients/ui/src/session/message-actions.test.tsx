import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { WorkbenchContext, type WorkbenchApi } from "../workbench/context.tsx";

import { offerDraft, takeDraft, takeDraftNotice } from "./drafts.ts";
import { messageActionsBusy, messageBoundaryId } from "./message-action-rules.ts";
import type { TimelinePlan, UserBlock } from "./model.ts";
import { initialWatch, reduceWatch } from "./transcript.ts";
import { Transcript } from "./Transcript.tsx";
import { MessageActionDialog, UserMessage } from "./UserMessage.tsx";
import type { MessageActionControls } from "./useMessageActions.ts";
import { parseSessionLine } from "./wire.ts";

const controls: MessageActionControls = { start() {}, cancel() {}, confirm() {}, changeText() {}, requestEdit() {}, confirmEdit() {}, dismissEditConfirm() {}, retryPreview() {} };
const prompt: UserBlock = { kind: "user", key: "one", entryId: "stored#0", text: "Find the crow" };
const plan: TimelinePlan = { planId: "plan", boundary: { userMessageId: "stored", prompt: prompt.text, position: 0, hasImages: false }, keptMessageCount: 4, setAsideMessageCount: 3 };

test("stored prompts show three labelled actions and unsaved prompts show none", () => {
    const html = renderToStaticMarkup(<UserMessage block={prompt} first={false} busy={false} actionPending={false} controls={controls} />);
    expect(html).toContain('aria-label="Fork from here"');
    expect(html).toContain('aria-label="Rewind to here"');
    expect(html).toContain('aria-label="Edit"');
    expect(html).toContain("Files are not rolled back.");
    const unsaved = renderToStaticMarkup(<UserMessage block={{ ...prompt, entryId: undefined }} first={false} busy={false} actionPending={false} controls={controls} />);
    expect(unsaved).not.toContain('aria-label="Fork from here"');
    expect(messageBoundaryId("stored#0")).toBe("stored");
    expect(messageBoundaryId("stored#1")).toBeUndefined();
});

test("the first prompt keeps its text, image and find entry on the user turn", () => {
    const html = renderToStaticMarkup(<UserMessage block={{ ...prompt, attachments: [{ id: "image" }] }} first busy={false} actionPending={false} controls={controls} />);
    expect(html).toContain('<div class="user-turn" data-find-entry="stored#0">Find the crow<div class="sent-image-cards">');
    expect(html).not.toContain('class="user-message-text"');
    expect(html).toContain('aria-label="Fork from here"');
});

test("image and busy prompts explain unavailable actions", () => {
    const image = renderToStaticMarkup(<UserMessage block={{ ...prompt, attachments: [{ id: "image" }] }} first={false} busy={false} actionPending={false} controls={controls} />);
    expect(image).toContain("Prompts with images cannot be rewound.");
    expect(image.toLowerCase()).toContain("images are not copied");
    const idle = { ...initialWatch("session"), phase: "attached" as const };
    expect(messageActionsBusy(idle)).toBe(false);
    expect(messageActionsBusy({ ...idle, status: "working" })).toBe(true);
    expect(messageActionsBusy({ ...idle, queue: [{ content: "waiting", state: "held" }] })).toBe(true);
    expect(renderToStaticMarkup(<UserMessage block={prompt} first={false} busy actionPending={false} controls={controls} />)).toContain("Message actions wait");
});

test("a pending action disables all actions on its own row", () => {
    const state = { kind: "rewind" as const, stage: "previewing" as const, block: prompt, boundaryId: "stored", text: prompt.text };
    const html = renderToStaticMarkup(<UserMessage block={prompt} first={false} busy={false} actionPending controls={controls} state={state} />);
    expect((html.match(/aria-disabled="true"/g) ?? []).length).toBe(3);
    expect((html.match(/Finish the current message action first\./g) ?? []).length).toBe(6);
});

test("edit and rewind describe the shown plan and preserve drafts", () => {
    const state = { kind: "edit" as const, stage: "editing" as const, block: prompt, boundaryId: "stored", text: "New text", plan };
    const editor = renderToStaticMarkup(<UserMessage block={prompt} first={false} busy={false} actionPending controls={controls} state={state} />);
    expect(editor).toContain("2 later messages will be set aside.");
    expect(editor).toContain("Files are not rolled back.");
    expect(editor).toContain("Enter saves. Shift+Enter adds a line. 2 later messages will be set aside. Files are not rolled back.");
    expect(editor).toContain(">Save</button>");
    const rewind = renderToStaticMarkup(<MessageActionDialog actions={{ controls, state: { ...state, kind: "rewind", stage: "confirming" } }} busy={false} />);
    expect(rewind).toContain("Keeps 4 messages and sets aside 3 messages");
    expect(rewind).toContain("any existing draft stays");
    expect(rewind).toContain("Files are not rolled back.");
    offerDraft("message-action-test", "first");
    offerDraft("message-action-test", "second", "Recovered");
    expect(takeDraft("message-action-test")).toBe("first\nsecond");
    expect(takeDraftNotice("message-action-test")).toBe("Recovered");
});

test("single preview counts use singular nouns", () => {
    const one = { ...plan, keptMessageCount: 1, setAsideMessageCount: 2 };
    const state = { kind: "edit" as const, stage: "editing" as const, block: prompt, boundaryId: "stored", text: "Text", plan: one };
    const editor = renderToStaticMarkup(<UserMessage block={prompt} first={false} busy={false} actionPending controls={controls} state={state} />);
    expect(editor).toContain("1 later message will be set aside.");
    const checking = renderToStaticMarkup(<UserMessage block={prompt} first={false} busy={false} actionPending controls={controls} state={{ ...state, stage: "previewing", plan: undefined }} />);
    expect(checking).toContain("Checking later messages…");
    const unavailable = renderToStaticMarkup(<UserMessage block={prompt} first={false} busy={false} actionPending controls={controls} state={{ ...state, plan: undefined }} />);
    expect(unavailable).toContain("The later message count is unavailable.");
    const rewind = renderToStaticMarkup(<MessageActionDialog actions={{ controls, state: { ...state, kind: "rewind", stage: "confirming", plan: { ...one, setAsideMessageCount: 1 } } }} busy={false} />);
    expect(rewind).toContain("Keeps 1 message and sets aside 1 message.");
});

test("the edit confirmation describes the rewind and offers Don't show again", () => {
    const state = { kind: "edit" as const, stage: "confirming" as const, block: prompt, boundaryId: "stored", text: "New text", plan };
    const html = renderToStaticMarkup(<MessageActionDialog actions={{ controls, state }} busy={false} />);
    expect(html).toContain("Rewind and send this edit?");
    expect(html).toContain("Your edit replaces the original message and takes everything after it out of the conversation. This can&#x27;t be undone.");
    expect(html).toContain("Don&#x27;t show again");
    expect(html).toContain('type="checkbox"');
    expect(html).not.toContain('checked=""');
    expect(html).toContain('aria-labelledby="message-edit-confirm-title"');
    expect(html).toContain("Cancel");
    expect(html).toContain("Rewind and send");
});

test("turns without reply text retain the reply menu without a copy button", () => {
    const workbench = { openMenu() {} } as unknown as WorkbenchApi;
    const html = renderToStaticMarkup(
        <WorkbenchContext.Provider value={workbench}>
            <Transcript blocks={[prompt, { kind: "notice", key: "notice", tone: "info", text: "Finished" }]} running={false} replyMenu />
        </WorkbenchContext.Provider>,
    );
    expect(html).toContain('aria-label="Reply menu"');
    expect(html).not.toContain('title="Copy reply"');
});

test("accepted prompt admission identifies the confirmed send", () => {
    const message = parseSessionLine(JSON.stringify({ type: "prompt_admission", status: "accepted", requestId: "send-1" }));
    expect(message).toEqual({ type: "prompt_admitted", requestId: "send-1" });
    if (message === undefined) throw new Error("admission did not parse");
    expect(reduceWatch(initialWatch("session"), message).admittedPrompt).toBe("send-1");
});
