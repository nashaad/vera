import { randomUUID } from "node:crypto";

import type { PluginInstallPreviewResult } from "../../../ui/src/protocol/bridge.ts";
import type { InstallSources } from "../plugin-install-sources.ts";
import type { PluginInstallTask, PluginInstallTaskReply } from "../plugin-install/task-protocol.ts";

export interface FolderPreviewWiring {
    readonly run: (task: PluginInstallTask) => Promise<PluginInstallTaskReply>;
    readonly sources: InstallSources;
}

const UNREADABLE = "Vera could not read that plugin folder.";

// Unpacks a plugin folder in a task process and holds its source under a token for the confirm call.
export async function previewPluginFolder(wiring: FolderPreviewWiring, source: string, catalog?: string): Promise<PluginInstallPreviewResult> {
    try {
        const reply = await wiring.run({ kind: "preview", source });
        if (!reply.ok) return reply;
        if (reply.preview === undefined) return { ok: false, reason: UNREADABLE };
        const token = randomUUID();
        wiring.sources.add(token, catalog === undefined ? { source } : { source, catalog });
        return { ok: true, token, preview: reply.preview };
    } catch {
        return { ok: false, reason: UNREADABLE };
    }
}
