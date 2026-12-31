import { useEffect, useState } from "react";

import { latchedFolder } from "../customize/catalog.ts";
import { useActiveSession } from "../session/activeSession.ts";

// Starts at the folder on screen; otherwise the latest folder is kept until the user picks another.
export function useChosenFolder(folders: readonly string[]): readonly [string | undefined, (folder: string) => void] {
    const active = useActiveSession();
    const [chosen, setChosen] = useState<string | undefined>(() => (active === undefined || active.chat ? undefined : active.folder));
    const folder = latchedFolder(chosen, folders);
    useEffect(() => {
        if (chosen === undefined && folder !== undefined) setChosen(folder);
    }, [chosen, folder]);
    return [folder, setChosen];
}
