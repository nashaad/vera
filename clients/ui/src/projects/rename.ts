import { MAX_TITLE_BYTES } from "../../../../extensions/projects/limits.ts";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { parseProjectUpdate } from "../protocol/projects.ts";
import { EMPTY_TITLE_ERROR, TITLE_LIMIT_ERROR, utf8ByteLength } from "./create.ts";

export type ProjectRenameResult =
    | { readonly ok: true; readonly id: string; readonly title: string }
    | { readonly ok: false; readonly reason: string };

export function projectTitleProblem(title: string): string | undefined {
    const trimmed = title.trim();
    if (trimmed.length === 0) return EMPTY_TITLE_ERROR;
    if (utf8ByteLength(trimmed) > MAX_TITLE_BYTES) return TITLE_LIMIT_ERROR;
    return undefined;
}

export async function renameProject(
    projectId: string,
    title: string,
    bridge: DesktopBridge | undefined = window.veraDesktop,
): Promise<ProjectRenameResult> {
    const projects = bridge?.projects;
    if (projects === undefined) return { ok: false, reason: "Projects are not available in this window." };
    const problem = projectTitleProblem(title);
    if (problem !== undefined) return { ok: false, reason: problem };
    try {
        const reply = await projects("update", { id: projectId, title: title.trim() });
        if (!reply.ok) return { ok: false, reason: reply.reason };
        const parsed = parseProjectUpdate(reply.value);
        if (parsed === undefined) return { ok: false, reason: "The project name could not be read." };
        return { ok: true, id: parsed.id, title: parsed.title };
    } catch {
        return { ok: false, reason: "The project could not be renamed." };
    }
}
