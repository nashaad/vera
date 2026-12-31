import { useState } from "react";

import { FolderRefusalNotice } from "../components/FolderRefusalNotice.tsx";
import { shortenPath } from "../components/homePath.ts";
import { PlusIcon } from "../components/Icons.tsx";
import { LinkedFolderRow } from "../components/LinkedFolderRow.tsx";
import { FolderRemoveConfirmation } from "../projects/FolderRemoveConfirmation.tsx";
import type { ActiveSession } from "../session/activeSession.ts";
import { pickAndAddFolders, removeFolder } from "../session/folders.ts";

export function LinkedFoldersSection({ session }: { readonly session: ActiveSession }) {
    const [removing, setRemoving] = useState<string | undefined>(undefined);
    const { folders = [], folderRefusals, phase } = session.watch;
    return (
        <section className="context-view-section">
            <div className="context-section-head">
                <h3>Folders</h3>
                <button type="button" className="ghost-btn linked-folder-add" aria-label="Add folder" title="Add folder"
                    disabled={phase !== "attached" && phase !== "attaching"}
                    onClick={() => void pickAndAddFolders(session.bridge, session.send, "pane")}>
                    <PlusIcon />
                </button>
            </div>
            {folders.length === 0
                ? <p className="context-muted">No linked folders.</p>
                : <ul className="project-file-list">
                    {folders.map((path) => <LinkedFolderRow key={path} path={path} onRemove={() => setRemoving(path)} />)}
                </ul>}
            {removing === undefined ? null : (
                <FolderRemoveConfirmation
                    path={removing}
                    message={`Remove ${shortenPath(removing)} from this session? The folder and its files stay where they are.`}
                    busy={false}
                    onCancel={() => setRemoving(undefined)}
                    onConfirm={() => {
                        removeFolder(session.send, removing, "pane");
                        setRemoving(undefined);
                    }}
                />
            )}
            <FolderRefusalNotice place="pane" agentId={session.agentId} refusals={folderRefusals} className="context-error" />
        </section>
    );
}
