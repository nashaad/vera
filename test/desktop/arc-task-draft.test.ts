import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { TaskBodyEditor } from "../../clients/ui/src/pages/arc/TaskBodyEditor.tsx";
import { beginTaskBodySave, createTaskBodyDraft, editTaskBody, failTaskBodySave, finishTaskBodySave, hasTaskBodyConflict, isTaskBodyDirty, receiveTaskBody } from "../../clients/ui/src/pages/arc/task-body-draft.ts";

const original = { taskId: "crow/1", body: "", bodyVersion: 1 };

test("@core empty bodies save with version one; invalid versions cannot save", () => {
    const draft = editTaskBody(createTaskBodyDraft(original), "map");
    expect(beginTaskBodySave(draft).saving).toEqual({ body: "map", baseVersion: 1 });
    const missing = editTaskBody(createTaskBodyDraft({ taskId: "crow/1", body: "" }), "map");
    expect(beginTaskBodySave(missing)).toBe(missing);
    for (const bodyVersion of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
        const invalid = editTaskBody(createTaskBodyDraft({ ...original, bodyVersion }), "map");
        expect(beginTaskBodySave(invalid)).toBe(invalid);
    }
});

test("@core polls preserve dirty text and base version and expose the server body", () => {
    const draft = editTaskBody(createTaskBodyDraft(original), "draft");
    const polled = receiveTaskBody(draft, { ...original, body: "server", bodyVersion: 2 });
    expect(polled.body).toBe("draft");
    expect(polled.baseVersion).toBe(1);
    expect(polled.server.body).toBe("server");
    expect(hasTaskBodyConflict(polled)).toBe(true);
    expect(beginTaskBodySave(polled).saving?.baseVersion).toBe(1);
    expect(receiveTaskBody(createTaskBodyDraft(original), { ...original, body: "new", bodyVersion: 2 }).body).toBe("new");
});

test("@core failed save preserves draft and precondition for retry", () => {
    const saving = beginTaskBodySave(editTaskBody(createTaskBodyDraft(original), "draft"));
    expect(beginTaskBodySave(saving)).toBe(saving);
    const failed = failTaskBodySave(saving, "Conflict");
    expect(failed.error).toBe("Conflict");
    expect(failed.body).toBe("draft");
    expect(failed.baseVersion).toBe(1);
    expect(beginTaskBodySave(failed).saving).toEqual({ body: "draft", baseVersion: 1 });
});

test("@core successful save retains typing during request and only advances confirmed baseline", () => {
    const saving = beginTaskBodySave(editTaskBody(createTaskBodyDraft(original), "first"));
    const typed = editTaskBody(saving, "second");
    const done = finishTaskBodySave(typed, { body: "first", bodyVersion: 2 });
    expect(done.body).toBe("second");
    expect(done.baseBody).toBe("first");
    expect(done.baseVersion).toBe(2);
    expect(isTaskBodyDirty(done)).toBe(true);
    expect(hasTaskBodyConflict(done)).toBe(false);
});

test("a conflicting poll during a save remains visible after success", () => {
    const saving = beginTaskBodySave(editTaskBody(createTaskBodyDraft(original), "draft"));
    const polled = receiveTaskBody(saving, { ...original, body: "other", bodyVersion: 3 });
    const done = finishTaskBodySave(polled, { body: "draft", bodyVersion: 2 });
    expect(done.server.body).toBe("other");
    expect(hasTaskBodyConflict(done)).toBe(true);
});

test("older polls cannot replace a newer server snapshot", () => {
    let state = createTaskBodyDraft(original);
    state = receiveTaskBody(state, { ...original, body: "newer", bodyVersion: 3 });
    state = receiveTaskBody(state, { ...original, body: "older", bodyVersion: 2 });
    expect(state.body).toBe("newer");
    expect(state.baseVersion).toBe(3);
});

test("@core switching tasks holds a dirty draft and prevents saving against the new task", () => {
    const draft = editTaskBody(createTaskBodyDraft(original), "draft");
    const switched = receiveTaskBody(draft, { taskId: "crow/2", body: "another", bodyVersion: 3 });
    expect(switched.taskId).toBe("crow/1");
    expect(switched.body).toBe("draft");
    expect(switched.switchedTo?.taskId).toBe("crow/2");
    expect(beginTaskBodySave(switched)).toBe(switched);
    expect(receiveTaskBody(switched, original).switchedTo).toBeNull();
    expect(receiveTaskBody(createTaskBodyDraft(original), { taskId: "crow/2", body: "another" }).taskId).toBe("crow/2");
});

test("editor renders safe read-only controls and explicit save", () => {
    const save = async (body: string, bodyVersion: number) => ({ body, bodyVersion });
    const noVersion = renderToStaticMarkup(createElement(TaskBodyEditor, { taskId: "crow/1", body: "", onSave: save }));
    expect(noVersion).toContain("a body version is required");
    expect(noVersion).toContain('readOnly=""');
    const zeroVersion = renderToStaticMarkup(createElement(TaskBodyEditor, { ...original, bodyVersion: 0, onSave: save }));
    expect(zeroVersion).toContain("a body version is required");
    expect(zeroVersion).toContain('readOnly=""');
    const noCallback = renderToStaticMarkup(createElement(TaskBodyEditor, { ...original }));
    expect(noCallback).toContain("saving is not available");
    expect(noCallback).toContain('readOnly=""');
    const editable = renderToStaticMarkup(createElement(TaskBodyEditor, { ...original, onSave: save }));
    expect(editable).not.toContain('readOnly=""');
    expect(editable).toMatch(/<button[^>]*disabled=""[^>]*>Save<\/button>/);
});
