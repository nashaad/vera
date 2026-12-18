import { useEffect, useMemo, useRef, useState } from "react";

import { shortenPath } from "../components/homePath.ts";
import { useDefaultAction } from "../overlays/useDefaultAction.ts";
import { MAX_PROJECT_FOLDERS, type ProjectFileEntry, type ProjectFileRoot } from "../protocol/projects.ts";
import { relativeTime } from "../protocol/sessions.ts";
import { Markdown } from "../session/Markdown.tsx";
import { childPath } from "../views/files.ts";
import type {
    ProjectPanelArtifactRow,
    ProjectPanelArtifacts,
    ProjectPanelDescription,
    ProjectPanelFiles,
    ProjectPanelFolders,
    ProjectPanelLocation,
    ProjectPanelRoots,
} from "./panel-protocol.ts";

const RELATIVE_TICK_MS = 60_000;

type Row =
    | {
        readonly kind: "artifact";
        readonly key: string;
        readonly name: string;
        readonly edited: number;
        readonly artifact: ProjectPanelArtifactRow;
    }
    | {
        readonly kind: "root";
        readonly key: string;
        readonly name: string;
        readonly edited: number;
        readonly root: ProjectFileRoot;
    }
    | {
        readonly kind: "file";
        readonly key: string;
        readonly name: string;
        readonly edited: number;
        readonly entry: ProjectFileEntry;
    };

export interface ContextPanelViewProps {
    readonly projectTitle: string;
    readonly description: ProjectPanelDescription;
    readonly folders: ProjectPanelFolders;
    readonly artifacts: ProjectPanelArtifacts;
    readonly roots: ProjectPanelRoots;
    readonly location?: ProjectPanelLocation;
    readonly files: ProjectPanelFiles;
    readonly onRequestRenameProject: () => void;
    readonly onSaveDescription: (text: string, version: string) => void;
    readonly onAddFolder: () => void;
    readonly onRequestRemoveFolder: (folder: string) => void;
    readonly onConfirmRemoveFolder: (folder: string) => void;
    readonly onCancelRemoveFolder: () => void;
    readonly onRevealFolder: (folder: string) => void;
    readonly onEnterRoot: (path: string) => void;
    readonly onEnterFolder: (path: string) => void;
    readonly onLeaveFolder: () => void;
    readonly onGoBack: () => void;
    readonly onLoadFilePage: (page: number) => void;
    readonly onOpenFile: (path: string) => void;
    readonly onOpenArtifact: (sessionId: string, name: string) => void;
}

function FolderRemoveConfirmation({ path, busy, onCancel, onConfirm }: {
    readonly path: string;
    readonly busy: boolean;
    readonly onCancel: () => void;
    readonly onConfirm: () => void;
}) {
    const dialog = useRef<HTMLDivElement>(null);
    useDefaultAction(dialog);
    return <div ref={dialog} className="project-folder-confirm" role="alertdialog" aria-label={`Remove ${shortenPath(path)}`}>
        <p>Remove {shortenPath(path)} from this project? The project's permission to start threads
            there is revoked now. Threads already running there are not stopped. New threads there will
            need approval.</p>
        <div className="project-folder-confirm-actions">
            <button type="button" className="ghost-btn" disabled={busy} onClick={onCancel}>Cancel</button>
            <button type="button" className="ghost-btn project-folder-confirm-remove" data-default-action disabled={busy}
                onClick={onConfirm}>
                {busy ? "Removing..." : "Remove"}
            </button>
        </div>
    </div>;
}

// The Context tab with no store reads: instructions, folders, roots and the current file page
// arrive in the snapshot, and every click leaves as a callback. The description draft is local
// because it is only ever saved as a whole.
export function ContextPanelView(props: ContextPanelViewProps) {
    const { description, folders, artifacts, roots, location, files } = props;
    const removing = folders.removing;
    const [now, setNow] = useState(() => Date.now());
    const [editing, setEditing] = useState(false);
    const [draft, setDraft] = useState("");
    const [submitting, setSubmitting] = useState(false);
    const [attemptToken, setAttemptToken] = useState(0);
    const [failureHidden, setFailureHidden] = useState(true);
    const saving = description.saving || submitting;
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), RELATIVE_TICK_MS);
        return () => window.clearInterval(timer);
    }, []);
    useEffect(() => {
        if (!submitting || description.saving) return;
        if (description.saveToken === attemptToken) return;
        setSubmitting(false);
        if (description.saveFailure === undefined) setEditing(false);
        else setFailureHidden(false);
    }, [submitting, description.saving, description.saveToken, description.saveFailure, attemptToken]);
    const startEdit = (): void => {
        setDraft(description.text ?? "");
        setFailureHidden(true);
        setEditing(true);
    };
    const cancelEdit = (): void => {
        if (saving) return;
        setEditing(false);
        setFailureHidden(true);
    };
    const saveEdit = (): void => {
        if (saving || description.version === undefined) return;
        setSubmitting(true);
        setAttemptToken(description.saveToken);
        setFailureHidden(true);
        props.onSaveDescription(draft, description.version);
    };
    const saveFailure = editing && !failureHidden ? description.saveFailure : undefined;
    const rows = useMemo<Row[]>(() => {
        if (location !== undefined) {
            return files.rows.map((entry) => ({
                kind: "file" as const,
                key: `file:${entry.name}`,
                name: entry.name,
                edited: entry.modified_at,
                entry,
            })).sort((left, right) => right.edited - left.edited || left.name.localeCompare(right.name));
        }
        const listing: Row[] = [
            ...artifacts.rows.map((artifact) => ({
                kind: "artifact" as const,
                key: `artifact:${artifact.sessionId}/${artifact.name}`,
                name: artifact.title,
                edited: artifact.updatedAt,
                artifact,
            })),
            ...roots.rows.map((root) => ({
                kind: "root" as const,
                key: `root:${root.path}`,
                name: root.name,
                edited: 0,
                root,
            })),
        ];
        return listing.sort((left, right) => right.edited - left.edited || left.name.localeCompare(right.name));
    }, [artifacts.rows, roots.rows, location, files.rows]);
    const busyLabel = folders.busy && removing === undefined ? "Adding..." : "Add folder";
    const listFailure = location === undefined ? (roots.failure ?? artifacts.failure) : files.failure;
    const openEntry = (entry: ProjectFileEntry): void => {
        if (location === undefined) return;
        const path = childPath(location.folder, entry.name);
        if (entry.kind === "folder") props.onEnterFolder(path);
        else props.onOpenFile(path);
    };
    return <div className="context-panel">
        <div className="context-scroll">
            <section className="project-context-title" data-context-section="title">
                <h3 className="context-section-title">Project</h3>
                <div className="project-context-title-row">
                    <span className="project-context-name">{props.projectTitle}</span>
                    <button type="button" className="ghost-btn" onClick={props.onRequestRenameProject}>Rename</button>
                </div>
            </section>
            <section className="project-instructions" data-context-section="instructions">
                <div className="context-section-head">
                    <h3 className="context-section-title">Instructions</h3>
                    {description.text !== undefined && !editing
                        ? <button type="button" className="ghost-btn" onClick={startEdit}>Edit</button>
                        : null}
                </div>
                {editing
                    ? <div className="project-description-edit">
                        <textarea
                            className="request-textarea project-description-input"
                            aria-label="Project description"
                            value={draft}
                            disabled={saving}
                            onChange={(event) => {
                                setDraft(event.target.value);
                                setFailureHidden(true);
                            }}
                        />
                        {saveFailure === undefined
                            ? null
                            : <p className="context-error" role="alert">{saveFailure}</p>}
                        <div className="project-description-actions">
                            <button type="button" className="ghost-btn" disabled={saving} onClick={cancelEdit}>Cancel</button>
                            <button type="button" className="ghost-btn" disabled={saving} onClick={saveEdit}>
                                {saving ? "Saving…" : "Save"}
                            </button>
                        </div>
                    </div>
                    : description.text === undefined
                        ? <p className="context-muted">{description.failure ?? "Loading instructions."}</p>
                        : <div className="project-instructions-text"><Markdown text={description.text} document /></div>}
            </section>
            <section className="project-folders" data-context-section="folders">
                <h3 className="context-section-title">Folders</h3>
                {folders.status === "loading" || folders.status === "idle"
                    ? <p className="context-muted">Loading folders.</p>
                    : folders.status === "error"
                        ? <p className="context-muted">{folders.reason ?? "The project folders could not be read."}</p>
                        : folders.folders.length === 0
                            ? <p className="context-muted">This project works in its own files folder.</p>
                            : <ul className="project-folder-list">
                                {folders.folders.map((folder) => <li className="project-folder" key={folder}>
                                    <button type="button" className="project-folder-path" title={folder}
                                        onClick={() => props.onRevealFolder(folder)}>
                                        {shortenPath(folder)}
                                    </button>
                                    <button type="button" className="ghost-btn project-folder-remove"
                                        aria-label={`Remove ${shortenPath(folder)}`} title="Remove folder"
                                        disabled={folders.busy} onClick={() => props.onRequestRemoveFolder(folder)}>
                                        Remove
                                    </button>
                                </li>)}
                            </ul>}
                {removing !== undefined ? <FolderRemoveConfirmation path={removing} busy={folders.busy}
                    onCancel={props.onCancelRemoveFolder} onConfirm={() => props.onConfirmRemoveFolder(removing)} /> : null}
                <div className="project-folder-controls">
                    <button type="button" className="ghost-btn" disabled={folders.busy || folders.folders.length >= MAX_PROJECT_FOLDERS}
                        title={folders.folders.length >= MAX_PROJECT_FOLDERS
                            ? `A project lists at most ${MAX_PROJECT_FOLDERS} folders.`
                            : undefined}
                        onClick={props.onAddFolder}>
                        {busyLabel}
                    </button>
                </div>
                {folders.failure !== undefined ? <p className="context-error" role="alert">{folders.failure}</p> : null}
            </section>
            <section className="project-pinned" data-context-section="pinned">
                <h3 className="context-section-title">Pinned</h3>
                <div className="project-pinned-drop" aria-disabled="true" title="Pinning files is not available yet">
                    Drop files to pin
                </div>
            </section>
            <section className="project-files" data-context-section="files">
                {location !== undefined ? <div className="project-files-location">
                    <button type="button" className="ghost-btn project-files-back" onClick={props.onGoBack}>
                        Back
                    </button>
                    <span className="project-files-breadcrumb" title={location.folder}>
                        <button type="button" className="project-files-link" onClick={props.onLeaveFolder}>{location.root.name}</button>
                        {location.breadcrumb.map((part) => <span key={part} className="project-files-crumb"> / {part}</span>)}
                    </span>
                </div> : null}
                <div className="project-files-head">
                    <span>Name</span>
                    <span>Edited</span>
                </div>
                {rows.length === 0 ? (
                    listFailure !== undefined
                        ? <p className="context-error" role="alert">{listFailure}</p>
                        : <p className="context-muted">{location === undefined
                            ? (roots.loading ? "Loading files." : "No files yet.")
                            : (files.loading ? "Loading files." : "Empty folder.")}</p>
                ) : (
                    <ul className="project-file-list">
                        {rows.map((row) => <li key={row.key}>
                            {row.kind === "artifact" ? <button type="button" className="project-file-row"
                                onClick={() => props.onOpenArtifact(row.artifact.sessionId, row.artifact.name)}
                                disabled={!artifacts.available} title={row.artifact.title}>
                                <span className="project-file-name">
                                    <span className="project-file-title">{row.artifact.title}</span>
                                    <span className="project-file-kind">Artifact</span>
                                </span>
                                <span className="project-file-edited">{relativeTime(row.artifact.updatedAt, now)}</span>
                            </button> : row.kind === "root" ? <button type="button" className="project-file-row"
                                onClick={() => props.onEnterRoot(row.root.path)}
                                title={row.root.path}>
                                <span className="project-file-name">
                                    <span className="project-file-title">{row.name}</span>
                                    <span className="project-file-kind">
                                        {row.root.kind === "files" ? "Project files" : "Project folder"}
                                    </span>
                                </span>
                                <span className="project-file-edited" />
                            </button> : <button type="button" className="project-file-row"
                                onClick={() => openEntry(row.entry)}
                                title={row.entry.kind === "folder" ? `${row.entry.name} (folder)` : row.entry.name}>
                                <span className="project-file-name">
                                    <span className="project-file-title">{row.entry.name}</span>
                                    <span className="project-file-kind">
                                        {row.entry.kind === "folder" ? "Folder" : "File"}
                                    </span>
                                </span>
                                <span className="project-file-edited">{relativeTime(row.entry.modified_at, now)}</span>
                            </button>}
                        </li>)}
                    </ul>
                )}
                {rows.length > 0 && listFailure !== undefined
                    ? <p className="context-error" role="alert">{listFailure}</p>
                    : null}
                {location !== undefined && (files.page > 0 || files.hasNextPage) ? <div className="project-files-pager">
                    <button type="button" className="project-files-page" disabled={files.loading || files.page === 0}
                        onClick={() => props.onLoadFilePage(files.page - 1)}>
                        Previous page
                    </button>
                    <button type="button" className="project-files-page" disabled={files.loading || !files.hasNextPage}
                        onClick={() => props.onLoadFilePage(files.page + 1)}>
                        {files.loading ? "Loading..." : "Next page"}
                    </button>
                </div> : null}
                {location !== undefined && files.truncated && !files.hasNextPage ? <p className="context-muted project-files-note">
                    The list is partial: this folder has more than 20,000 entries. Only the first 20,000 read
                    are listed, newest first among them.{" "}
                    <button type="button" className="project-files-link"
                        onClick={() => props.onRevealFolder(location.folder)}>
                        Open the folder in Finder
                    </button>{" "}
                    to see the rest.
                </p> : null}
            </section>
        </div>
    </div>;
}
