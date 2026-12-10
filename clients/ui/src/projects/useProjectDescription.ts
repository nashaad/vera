import { useEffect, useRef, useState } from "react";

import { parseProjectDescription, parseProjectDescriptionWrite } from "../protocol/projects.ts";
import type { ProjectPanelDescription } from "./panel-protocol.ts";
import { subscribeProjectChanged } from "./projectChanges.ts";

// The host socket carries only the refusal message, so a stale write is recognized by this prefix.
const STALE_DESCRIPTION_PREFIX = "stale description version";
const STALE_DESCRIPTION_MESSAGE = "The description changed while you were editing. Your draft is kept; Save again to replace it.";

interface LoadedDescription {
    readonly text?: string;
    readonly version?: string;
    readonly failure?: string;
}

interface SaveState {
    readonly saving: boolean;
    readonly failure?: string;
    readonly token: number;
}

export interface ProjectDescriptionModel {
    readonly description: ProjectPanelDescription;
    saveDescription(text: string, version: string): Promise<void>;
}

// Reads and writes one project's description. The draft belongs to the editor, so this holds only what
// the snapshot needs: the saved text, its version, and the last save's outcome.
export function useProjectDescription(projectId: string): ProjectDescriptionModel {
    const [loaded, setLoaded] = useState<LoadedDescription>({});
    const [save, setSave] = useState<SaveState>({ saving: false, token: 0 });
    const [revision, setRevision] = useState(0);
    const saving = useRef(false);

    useEffect(() => {
        setLoaded({});
        setSave({ saving: false, token: 0 });
        saving.current = false;
    }, [projectId]);
    // A coordinator can write the description through its tools, so an open reader follows the host.
    useEffect(
        () => subscribeProjectChanged(projectId, () => setRevision((value) => value + 1)),
        [projectId],
    );
    useEffect(() => {
        const bridge = window.veraDesktop;
        if (bridge?.projects === undefined) {
            setLoaded({ failure: "Projects are not available in this window." });
            return;
        }
        let active = true;
        void bridge.projects("get-description", { project_id: projectId }).then((reply) => {
            if (!active) return;
            if (!reply.ok) {
                setLoaded({ failure: reply.reason });
                return;
            }
            const parsed = parseProjectDescription(reply.value);
            if (parsed === undefined) {
                setLoaded({ failure: "The project description could not be read." });
                return;
            }
            setLoaded({ text: parsed.text, version: parsed.version });
        }).catch(() => {
            if (active) setLoaded({ failure: "The project description could not be read." });
        });
        return () => { active = false; };
    }, [projectId, revision]);

    const settle = (failure?: string): void => {
        saving.current = false;
        setSave((previous) => ({
            saving: false,
            token: previous.token + 1,
            ...(failure === undefined ? {} : { failure }),
        }));
    };

    const saveDescription = async (text: string, version: string): Promise<void> => {
        if (saving.current) return;
        const bridge = window.veraDesktop;
        if (bridge?.projects === undefined) {
            settle("Projects are not available in this window.");
            return;
        }
        saving.current = true;
        setSave((previous) => ({ saving: true, token: previous.token }));
        try {
            const reply = await bridge.projects("set-description", { project_id: projectId, text, base_version: version });
            if (!reply.ok) {
                if (reply.reason.startsWith(STALE_DESCRIPTION_PREFIX)) {
                    const reread = await bridge.projects("get-description", { project_id: projectId });
                    if (reread.ok) {
                        const current = parseProjectDescription(reread.value);
                        if (current !== undefined) setLoaded({ text: current.text, version: current.version });
                    }
                    settle(STALE_DESCRIPTION_MESSAGE);
                    return;
                }
                settle(reply.reason);
                return;
            }
            const parsed = parseProjectDescriptionWrite(reply.value);
            if (parsed === undefined) {
                settle("The project description could not be saved.");
                return;
            }
            setLoaded({ text, version: parsed.version });
            settle(undefined);
        } catch {
            settle("The project description could not be saved.");
        }
    };

    return {
        description: {
            ...(loaded.text === undefined ? {} : { text: loaded.text }),
            ...(loaded.version === undefined ? {} : { version: loaded.version }),
            ...(loaded.failure === undefined ? {} : { failure: loaded.failure }),
            saving: save.saving,
            ...(save.failure === undefined ? {} : { saveFailure: save.failure }),
            saveToken: save.token,
        },
        saveDescription,
    };
}
