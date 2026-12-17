import { basename, dirname, isAbsolute, relative, sep } from "node:path";
import { sessionLabel } from "./session-label.ts";
import type { VeraClientPickerRequest, VeraClientPickerRow } from "../../src/sdk/extensions.ts";

export const RIGHT_PANE_PICKER_LIMIT = 100;

export interface RightPanePickerSession {
    readonly id: string;
    readonly title?: string;
    readonly handle?: string;
    readonly description?: string;
}

export interface RightPanePickerInput {
    readonly sideChats: readonly RightPanePickerSession[];
    readonly subagents: readonly RightPanePickerSession[];
    readonly workspace?: string;
    readonly files: readonly string[];
    readonly newChatAvailable?: boolean;
}

export type RightPanePickerTarget =
    | { readonly kind: "new-chat" }
    | { readonly kind: "side-chat"; readonly id: string }
    | { readonly kind: "subagent"; readonly id: string }
    | { readonly kind: "file"; readonly path: string };

export interface RightPanePickerModel {
    readonly request: VeraClientPickerRequest;
    readonly targets: ReadonlyMap<string, RightPanePickerTarget>;
}

export function buildRightPanePicker(input: RightPanePickerInput): RightPanePickerModel {
    const rows: VeraClientPickerRow[] = [];
    const targets = new Map<string, RightPanePickerTarget>();
    if (input.newChatAvailable !== false) {
        rows.push({ id: "new-chat", label: "+ New BTW", description: "Read-only chat with this conversation as context" });
        targets.set("new-chat", { kind: "new-chat" });
    }
    const addSessions = (sessions: readonly RightPanePickerSession[], kind: "side-chat" | "subagent", heading: string): void => {
        let count = 0;
        for (const session of sessions) {
            if (count >= RIGHT_PANE_PICKER_LIMIT) break;
            const id = `${kind}:${session.id}`;
            if (!session.id || targets.has(id)) continue;
            targets.set(id, { kind, id: session.id });
            rows.push({ id, label: sessionLabel({ title: session.title, handle: session.handle, id: session.id }), ...(session.description === undefined ? {} : { description: session.description }), heading });
            count++;
        }
    };
    addSessions(input.sideChats, "side-chat", "Side chats");
    addSessions(input.subagents, "subagent", "Subagents");
    let count = 0;
    for (const path of input.files) {
        if (count >= RIGHT_PANE_PICKER_LIMIT) break;
        const id = `file:${path}`;
        if (!path || targets.has(id)) continue;
        targets.set(id, { kind: "file", path });
        const directory = dirname(path);
        const local = input.workspace === undefined ? undefined : relative(input.workspace, directory);
        const description = local !== undefined && !isAbsolute(local) && local !== ".." && !local.startsWith(".." + sep)
            ? local || "."
            : directory;
        rows.push({ id, label: basename(path), description, heading: "Files" });
        count++;
    }
    return {
        request: {
            title: "Open in sidebar",
            rows,
            actions: [{ id: "open", label: "Open", keys: ["enter"] }],
        },
        targets,
    };
}
