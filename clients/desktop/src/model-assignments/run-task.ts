import { join } from "node:path";

import { checkVeraConfigValue, migrateShippedProviderDeclarations } from "../../../../src/config.ts";
import { AssignmentStore } from "./assignment-store.ts";
import { editOf, type AssignmentTask, type AssignmentTaskReply } from "./task-protocol.ts";

export function runAssignmentTask(task: AssignmentTask): AssignmentTaskReply {
    const store = new AssignmentStore(task.home, task.lastGood);
    const reply = answer(store, task);
    return store.lastGood === undefined ? reply : { ...reply, lastGood: store.lastGood };
}

function answer(store: AssignmentStore, task: AssignmentTask): AssignmentTaskReply {
    switch (task.kind) {
        case "read":
            return { kind: "read", result: store.read() };
        case "included-extensions":
            return { kind: "included-extensions", result: store.readDisabledIncluded() };
        case "edit":
            return { kind: "edit", result: store.edit(editOf(task.change)) };
        case "assign-all":
            return { kind: "assign-all", result: store.assignAll(task.provider, task.model) };
        case "extension-config":
            return { kind: "extension-config", result: store.readExtensionConfig(task.id) };
        case "check-config":
            return checkConfig(join(task.home, "config.json"), task.text);
    }
}

// The loader's own check, so a wrong value is refused before it can stop a start.
function checkConfig(path: string, text: string): AssignmentTaskReply {
    try {
        checkVeraConfigValue(path, migrateShippedProviderDeclarations(path, JSON.parse(text), { persist: false }));
    } catch (error) {
        return { kind: "check-config", problem: error instanceof Error ? error.message : String(error) };
    }
    return { kind: "check-config" };
}
