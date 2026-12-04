import { describe, expect, test } from "bun:test";

import {
    arrowUpAction,
    enterAction,
    escapeAction,
    folderChoices,
    folderMissingNotice,
    FOLDER_MISSING_TITLE,
    MOVE_TO_FOLDER_LABEL,
    moveRefusalNotice,
    promptRecallAction,
    sessionTitle,
    type PromptRecallAction,
    type PromptRecallContext,
} from "../../clients/ui/src/composer/rules.ts";
import { imageState, readyAttachments } from "../../clients/ui/src/composer/images.ts";
import { sendPrompt } from "../../clients/ui/src/composer/requests.ts";
import { createWatchEnd } from "../../clients/ui/src/session/watchEnd.ts";
import { takePendingPrompt, setPendingPrompt } from "../../clients/ui/src/session/pendingPrompt.ts";
import type { SessionRow } from "../../clients/ui/src/protocol/sessions.ts";

function row(id: string, workspace: string, updatedAt?: number, chat = false): SessionRow {
    return {
        id,
        name: id,
        workspace,
        status: "idle",
        live: false,
        chat,
        ...(updatedAt === undefined ? {} : { updatedAt }),
    };
}

describe("folderChoices", () => {
    test("lists each folder once, most recent session first", () => {
        const choices = folderChoices([
            row("a", "/work/alpha", 10),
            row("b", "/work/beta", 50),
            row("c", "/work/alpha", 90),
        ]);
        expect(choices.map((choice) => choice.folder)).toEqual(["/work/alpha", "/work/beta"]);
    });

    test("names each folder by its last path segment", () => {
        const [choice] = folderChoices([row("a", "/Users/me/Projects/vera/")]);
        expect(choice).toEqual({ folder: "/Users/me/Projects/vera/", name: "vera" });
    });

    test("caps the list at eight folders", () => {
        const rows = Array.from({ length: 12 }, (_, index) => row(`s${index}`, `/w/${index}`, index));
        const choices = folderChoices(rows);
        expect(choices).toHaveLength(8);
        expect(choices[0]?.folder).toBe("/w/11");
    });

    test("skips sessions with no folder", () => {
        expect(folderChoices([row("a", "", 5)])).toEqual([]);
    });

    test("@core skips chats, whose folder is the session's own", () => {
        const choices = folderChoices([
            row("chat", "/home/runtime/sessions/chat.jsonl.files", 99, true),
            row("a", "/work/alpha", 10),
        ]);
        expect(choices.map((choice) => choice.folder)).toEqual(["/work/alpha"]);
    });

    test("@core skips folders that are not known to exist when given the ones that do", () => {
        const rows = [row("a", "/work/gone", 90), row("b", "/work/kept", 50), row("c", "/work/other", 10)];
        expect(folderChoices(rows, 8, new Set(["/work/kept", "/work/other"])).map((choice) => choice.folder))
            .toEqual(["/work/kept", "/work/other"]);
        expect(folderChoices(rows, 8, new Set())).toEqual([]);
    });

    test("the limit counts only the folders that exist", () => {
        const rows = [row("a", "/work/gone", 90), row("b", "/work/kept", 50), row("c", "/work/other", 10)];
        expect(folderChoices(rows, 1, new Set(["/work/kept", "/work/other"])).map((choice) => choice.folder)).toEqual(["/work/kept"]);
    });
});

describe("sessionTitle", () => {
    test("takes the first non-empty line", () => {
        expect(sessionTitle("\n  Fix the build  \nmore")).toBe("Fix the build");
    });

    test("cuts to sixty code points, not UTF-16 units", () => {
        const emoji = "\u{1F600}".repeat(70);
        expect(Array.from(sessionTitle(emoji))).toHaveLength(60);
    });
});

describe("enterAction", () => {
    const idle = { shift: false, composing: false, empty: false, running: false, queued: false };

    test("sends a non-empty box", () => {
        expect(enterAction(idle)).toBe("send");
    });

    test("leaves Shift+Enter and IME confirmation to the textarea", () => {
        expect(enterAction({ ...idle, shift: true })).toBe("passthrough");
        expect(enterAction({ ...idle, composing: true, empty: true, running: true })).toBe("passthrough");
    });

    test("queues a non-empty box while running", () => {
        expect(enterAction({ ...idle, running: true })).toBe("send");
    });

    test("releases every queued prompt on an empty box while running", () => {
        expect(enterAction({ ...idle, empty: true, running: true, queued: true })).toBe("release-all");
    });

    test("aborts the turn on an empty box while running with nothing queued", () => {
        expect(enterAction({ ...idle, empty: true, running: true })).toBe("abort");
    });

    test("swallows Enter on an empty idle box", () => {
        expect(enterAction({ ...idle, empty: true })).toBe("none");
    });
});

describe("escapeAction", () => {
    test("releases the oldest prompt only on an empty box with a queue", () => {
        expect(escapeAction({ composing: false, empty: true, queued: true })).toBe("release-one");
        expect(escapeAction({ composing: false, empty: false, queued: true })).toBe("passthrough");
        expect(escapeAction({ composing: false, empty: true, queued: false })).toBe("passthrough");
        expect(escapeAction({ composing: true, empty: true, queued: true })).toBe("passthrough");
    });
});

describe("restored images", () => {
    test("@core a recalled image is already attached and ready to send", () => {
        const recalled = { requestId: "recalled-1", number: 2, name: "Image 2", attachmentId: "image-2" };
        expect(imageState(recalled, [])).toEqual({ kind: "attached", attachmentId: "image-2" });
        expect(readyAttachments([recalled], [])).toEqual({ kind: "ready", attachmentIds: ["image-2"] });
    });
});

describe("sendPrompt", () => {
    test("writes one prompt line and returns the request it sent", () => {
        const lines: string[] = [];
        const sent = sendPrompt((line) => lines.push(line), "hello");
        expect(lines).toHaveLength(1);
        expect(JSON.parse(lines[0] ?? "{}")).toEqual({ type: "prompt", content: "hello", requestId: sent.requestId });
        expect(sent.text).toBe("hello");
    });

    test("gives each prompt a different request id", () => {
        const send = (): void => undefined;
        expect(sendPrompt(send, "a").requestId).not.toBe(sendPrompt(send, "b").requestId);
    });
});

describe("arrow up", () => {
    test("withdraws only from an empty box with a held prompt", () => {
        expect(arrowUpAction({ composing: false, empty: true, held: true })).toBe("withdraw");
        expect(arrowUpAction({ composing: false, empty: false, held: true })).toBe("passthrough");
        expect(arrowUpAction({ composing: false, empty: true, held: false })).toBe("passthrough");
        expect(arrowUpAction({ composing: true, empty: true, held: true })).toBe("passthrough");
    });
});

describe("sent-prompt recall", () => {
    const base: PromptRecallContext = {
        key: "ArrowUp", text: "", empty: true, held: false, composing: false,
        modified: false, popup: false, selectionStart: 0, selectionEnd: 0,
        prompts: ["first", "second", "third"],
    };
    const replacement = (action: PromptRecallAction) => {
        if (action.kind !== "replace") throw new Error("expected a recalled prompt");
        return action;
    };

    test("@core empty history and non-empty new drafts leave arrows to the textarea", () => {
        expect(promptRecallAction({ ...base, prompts: [] })).toEqual({ kind: "passthrough" });
        expect(promptRecallAction({ ...base, text: "draft", empty: false })).toEqual({ kind: "passthrough" });
        expect(promptRecallAction({ ...base, key: "ArrowDown" })).toEqual({ kind: "passthrough" });
    });

    test("@core a held queue has priority over sent history", () => {
        expect(promptRecallAction({ ...base, held: true })).toEqual({ kind: "withdraw" });
        expect(promptRecallAction({ ...base, key: "ArrowDown", held: true })).toEqual({ kind: "passthrough" });
    });

    test("@core steps older, newer, clamps at the oldest and restores the original draft", () => {
        const third = replacement(promptRecallAction({ ...base, text: " ", selectionStart: 1, selectionEnd: 1 }));
        expect(third.text).toBe("third");
        const second = replacement(promptRecallAction({ ...base, text: third.text, empty: false, selectionStart: 5, selectionEnd: 5, recall: third.recall }));
        expect(second.text).toBe("second");
        const first = replacement(promptRecallAction({ ...base, text: second.text, empty: false, selectionStart: 6, selectionEnd: 6, recall: second.recall }));
        expect(first.text).toBe("first");
        expect(replacement(promptRecallAction({ ...base, text: first.text, empty: false, selectionStart: 5, selectionEnd: 5, recall: first.recall })).text).toBe("first");
        const forward = replacement(promptRecallAction({ ...base, key: "ArrowDown", text: first.text, empty: false, selectionStart: 5, selectionEnd: 5, recall: first.recall }));
        expect(forward.text).toBe("second");
        const newest = replacement(promptRecallAction({ ...base, key: "ArrowDown", text: third.text, empty: false, selectionStart: 5, selectionEnd: 5, recall: third.recall }));
        expect(newest).toEqual({ kind: "replace", text: " " });
    });

    test("@core pages and live prompts join history without losing the selected prompt", () => {
        const newest = Symbol();
        const recalled = replacement(promptRecallAction({ ...base, prompts: ["new"], identities: [newest] }));
        const older = Symbol();
        const afterPage = { ...base, text: "new", empty: false, selectionStart: 3, selectionEnd: 3,
            prompts: ["old", "new"], identities: [older, newest], recall: recalled.recall };
        const previous = replacement(promptRecallAction(afterPage));
        expect(previous.text).toBe("old");
        const another = Symbol();
        const forward = replacement(promptRecallAction({ ...afterPage, key: "ArrowDown", text: "old", recall: previous.recall,
            prompts: ["old", "new", "new"], identities: [older, newest, another] }));
        expect(forward.text).toBe("new");
        const latest = replacement(promptRecallAction({ ...afterPage, key: "ArrowDown", recall: forward.recall,
            prompts: ["old", "new", "new"], identities: [older, newest, another] }));
        expect(latest.recall?.identities?.[latest.recall.index]).toBe(another);
    });

    test("@core editing a recalled prompt returns both arrows to caret movement", () => {
        const recall = replacement(promptRecallAction(base)).recall;
        for (const key of ["ArrowUp", "ArrowDown"] as const) {
            expect(promptRecallAction({ ...base, key, text: "third!", empty: false, selectionStart: 6, selectionEnd: 6, recall })).toEqual({ kind: "passthrough" });
        }
    });

    test("@core multiline recall steps only on the first or last line", () => {
        const prompts = ["earlier", "one\ntwo"];
        const recall = replacement(promptRecallAction({ ...base, prompts })).recall;
        const multiline = { ...base, prompts, recall, text: "one\ntwo", empty: false };
        expect(promptRecallAction({ ...multiline, selectionStart: 7, selectionEnd: 7 })).toEqual({ kind: "passthrough" });
        expect(replacement(promptRecallAction({ ...multiline, selectionStart: 2, selectionEnd: 2 })).text).toBe("earlier");
        expect(promptRecallAction({ ...multiline, key: "ArrowDown", selectionStart: 2, selectionEnd: 2 })).toEqual({ kind: "passthrough" });
        expect(replacement(promptRecallAction({ ...multiline, key: "ArrowDown", selectionStart: 7, selectionEnd: 7 })).text).toBe("");
    });

    test("@core composition, modifiers, selection and popovers keep their arrows", () => {
        expect(promptRecallAction({ ...base, composing: true, held: true })).toEqual({ kind: "passthrough" });
        expect(promptRecallAction({ ...base, modified: true, held: true })).toEqual({ kind: "passthrough" });
        expect(promptRecallAction({ ...base, popup: true, held: true })).toEqual({ kind: "passthrough" });
        expect(promptRecallAction({ ...base, selectionStart: 0, selectionEnd: 1 })).toEqual({ kind: "passthrough" });
    });
});

describe("prompt lines with images", () => {
    test("carry attachment ids only when there are some", () => {
        const lines: string[] = [];
        const sent = sendPrompt((line) => lines.push(line), "look", ["img-1", "img-2"]);
        expect(JSON.parse(lines[0] ?? "{}")).toEqual({
            type: "prompt", content: "look", requestId: sent.requestId, attachmentIds: ["img-1", "img-2"],
        });
        sendPrompt((line) => lines.push(line), "plain", []);
        expect(JSON.parse(lines[1] ?? "{}").attachmentIds).toBeUndefined();
    });
});

describe("pending prompts", () => {
    test("take returns the text once and then nothing", () => {
        setPendingPrompt("agent-1", { text: "first", images: ["/tmp/a.png"] });
        expect(takePendingPrompt("agent-1")).toEqual({ text: "first", images: ["/tmp/a.png"] });
        expect(takePendingPrompt("agent-1")).toBeUndefined();
    });

    test("keeps a New Chat slash command marked for session-side execution", () => {
        setPendingPrompt("agent-command", { text: "/budget 5", images: [], slashCommand: true });
        expect(takePendingPrompt("agent-command")).toEqual({ text: "/budget 5", images: [], slashCommand: true });
    });

    test("@core preserves context metadata with the first prompt", () => {
        const prompt = { text: "Attached context:\n\nMap:\nCedar", images: [], hasPaneContexts: true };
        setPendingPrompt("agent-context", prompt);
        expect(takePendingPrompt("agent-context")).toEqual(prompt);
    });

    test("an unknown agent has no pending prompt", () => {
        expect(takePendingPrompt("never-set")).toBeUndefined();
    });
});

describe("missing folder wording", () => {
    test("the notice names the full path and the chip title says the folder is missing", () => {
        expect(folderMissingNotice("/Users/nash/Projects/gone")).toBe("The folder /Users/nash/Projects/gone no longer exists.");
        expect(FOLDER_MISSING_TITLE).toBe("Folder missing");
    });
});

describe("moving a conversation to a folder", () => {
    test("@core the action is labelled Move to folder with an ellipsis character", () => {
        expect(MOVE_TO_FOLDER_LABEL).toBe("Move to folder\u2026");
    });

    test("@core each refusal has its own short notice", () => {
        expect(moveRefusalNotice("collision")).toBe("Some of this chat's files have the same names as files in that folder.");
        expect(moveRefusalNotice("busy")).toBe("Vera is still working in this conversation. Try again when it finishes.");
        expect(moveRefusalNotice("invalid")).toBe("That folder can't be used.");
        expect(moveRefusalNotice("not_found")).toBe("This conversation no longer exists.");
        expect(moveRefusalNotice("failed")).toBe("The conversation could not be moved.");
    });

    test("a close during the watch's attempt is seen by a refusal, and a new attempt forgets it", () => {
        // The host closes the watch before it moves the files, so a failure after that finds it ended.
        const end = createWatchEnd();
        end.begin();
        expect(end.ended()).toBe(false);
        end.close();
        expect(end.ended()).toBe(true);
        end.begin();
        expect(end.ended()).toBe(false);
    });
});
