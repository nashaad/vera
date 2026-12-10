import { useEffect, useMemo, useRef, useState } from "react";

import { shortenPath } from "../components/homePath.ts";
import { ARTIFACTS_PAGE } from "../overlays/search-open.ts";
import type { ArtifactListing } from "../protocol/palette-sources.ts";
import {
    MAX_PROJECT_FOLDERS,
    parseProjectDescription,
    parseProjectDescriptionWrite,
    parseProjectFiles,
    parseProjectRoots,
    type ProjectFileCursor,
    type ProjectFileEntry,
    type ProjectFileRoot,
    type ProjectSummary,
} from "../protocol/projects.ts";
import { relativeTime } from "../protocol/sessions.ts";
import { openFileInFiles } from "../session/fileOpen.ts";
import { Markdown } from "../session/Markdown.tsx";
import { openAnnexPath } from "../pagepane/open.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { childPath } from "../views/files.ts";
import { useWorkbench } from "../workbench/context.tsx";
import { addProjectFolder, removeProjectFolder, useProjectFolders } from "./folders.ts";
import { RenameProjectDialog } from "./RenameProjectDialog.tsx";
import { clearProjectPanel } from "./selection.ts";

const MAX_LISTED_ARTIFACTS = 50;
const FILE_PAGE_SIZE = 50;
const RELATIVE_TICK_MS = 60_000;
// The host socket carries only the refusal message, so a stale write is recognized by this prefix.
const STALE_DESCRIPTION_PREFIX = "stale description version";
const STALE_DESCRIPTION_MESSAGE = "The description changed while you were editing. Your draft is kept; Save again to replace it.";

interface FileList {
    readonly folder?: string;
    readonly root?: string;
    readonly files: readonly ProjectFileEntry[];
    readonly total: number;
    readonly next: ProjectFileCursor | null;
    readonly truncated: boolean;
}

const EMPTY_FILE_LIST: FileList = { files: [], total: 0, next: null, truncated: false };

interface Location {
    readonly root: ProjectFileRoot;
    readonly folder: string;
}

type Row =
    | {
        readonly kind: "artifact";
        readonly key: string;
        readonly name: string;
        readonly edited: number;
        readonly artifact: ArtifactListing;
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

// Walks up one level without escaping the root the user entered from.
function parentPath(path: string, root: string): string | undefined {
    const trimmed = path.replace(/[\\/]+$/, "");
    if (trimmed === root.replace(/[\\/]+$/, "")) return undefined;
    const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
    const parent = cut <= 0 ? root : trimmed.slice(0, cut);
    const prefix = root.endsWith("/") || root.endsWith("\\") ? root : `${root}/`;
    const slashPrefix = root.endsWith("/") || root.endsWith("\\") ? root : `${root}\\`;
    return parent === root || parent.startsWith(prefix) || parent.startsWith(slashPrefix) ? parent : root;
}

function pathParts(folder: string, root: string): readonly string[] {
    if (folder === root) return [];
    const relative = folder.startsWith(root) ? folder.slice(root.length).replace(/^[\\/]+/, "") : folder;
    return relative.split(/[\\/]+/).filter((part) => part.length > 0);
}

export function ContextPanel({ project, coordinatorId }: {
    readonly project: ProjectSummary;
    readonly coordinatorId: string;
}) {
    const workbench = useWorkbench();
    const links = usePageLinks();
    const [description, setDescription] = useState<string>();
    const [descriptionVersion, setDescriptionVersion] = useState<string>();
    const [descriptionFailure, setDescriptionFailure] = useState<string>();
    const [editingDescription, setEditingDescription] = useState(false);
    const [descriptionDraft, setDescriptionDraft] = useState("");
    const [descriptionSaveFailure, setDescriptionSaveFailure] = useState<string>();
    const [savingDescription, setSavingDescription] = useState(false);
    const [renaming, setRenaming] = useState(false);
    const [artifacts, setArtifacts] = useState<readonly ArtifactListing[]>([]);
    const [artifactFailure, setArtifactFailure] = useState<string>();
    const [roots, setRoots] = useState<readonly ProjectFileRoot[]>([]);
    const [rootsFailure, setRootsFailure] = useState<string>();
    const [rootsLoading, setRootsLoading] = useState(false);
    const [location, setLocation] = useState<Location>();
    const [fileList, setFileList] = useState<FileList>(EMPTY_FILE_LIST);
    const [filePage, setFilePage] = useState(0);
    const fileCursors = useRef<readonly (ProjectFileCursor | null)[]>([null]);
    const [filesFailure, setFilesFailure] = useState<string>();
    const [filesLoading, setFilesLoading] = useState(false);
    const [folderFailure, setFolderFailure] = useState<string>();
    const [folderBusy, setFolderBusy] = useState(false);
    const [removing, setRemoving] = useState<string>();
    const [now, setNow] = useState(() => Date.now());
    const filesGeneration = useRef(0);
    const folderState = useProjectFolders(project.id);
    const folders = folderState.folders ?? [];
    const folderKey = folders.join("\n");
    useEffect(() => {
        setFolderFailure(undefined);
    }, [folderKey]);
    useEffect(() => {
        setDescription(undefined);
        setDescriptionVersion(undefined);
        setDescriptionFailure(undefined);
        setEditingDescription(false);
        setDescriptionDraft("");
        setDescriptionSaveFailure(undefined);
        setSavingDescription(false);
        const bridge = window.veraDesktop;
        if (bridge?.projects === undefined) {
            setDescriptionFailure("Projects are not available in this window.");
            return;
        }
        let active = true;
        void bridge.projects("get-description", { project_id: project.id }).then((reply) => {
            if (!active) return;
            if (!reply.ok) {
                setDescriptionFailure(reply.reason);
                return;
            }
            const parsed = parseProjectDescription(reply.value);
            if (parsed === undefined) {
                setDescriptionFailure("The project description could not be read.");
                return;
            }
            setDescription(parsed.text);
            setDescriptionVersion(parsed.version);
        }).catch(() => {
            if (active) setDescriptionFailure("The project description could not be read.");
        });
        return () => { active = false; };
    }, [project.id]);
    useEffect(() => {
        setArtifacts([]);
        setArtifactFailure(undefined);
        const bridge = window.veraDesktop;
        if (bridge === undefined) return;
        let active = true;
        const ids = new Set<string>([...(project.sessions ?? []).map((session) => session.id)]);
        void bridge.listArtifacts().then((reply) => {
            if (!active) return;
            if (!reply.ok) {
                setArtifactFailure(reply.reason);
                return;
            }
            const listed = reply.artifacts
                .filter((artifact) => ids.has(artifact.sessionId))
                .sort((left, right) => right.updatedAt - left.updatedAt)
                .slice(0, MAX_LISTED_ARTIFACTS);
            setArtifacts(listed);
        }).catch(() => {
            if (active) setArtifactFailure("Artifacts could not be read.");
        });
        return () => { active = false; };
    }, [project.id, project.sessions]);
    useEffect(() => {
        setLocation(undefined);
        setRoots([]);
        setRootsFailure(undefined);
        setRootsLoading(true);
        const bridge = window.veraDesktop;
        if (bridge?.projects === undefined) {
            setRootsFailure("Projects are not available in this window.");
            setRootsLoading(false);
            return;
        }
        let active = true;
        void bridge.projects("list-roots", { project_id: project.id }).then((reply) => {
            if (!active) return;
            if (!reply.ok) {
                setRootsFailure(reply.reason);
                setRootsLoading(false);
                return;
            }
            const parsed = parseProjectRoots(reply.value);
            if (parsed === undefined) {
                setRootsFailure("The project folders could not be read.");
                setRootsLoading(false);
                return;
            }
            setRoots(parsed.roots);
            setRootsLoading(false);
        }).catch(() => {
            if (!active) return;
            setRootsFailure("The project folders could not be read.");
            setRootsLoading(false);
        });
        return () => { active = false; };
    }, [project.id, folderKey]);
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), RELATIVE_TICK_MS);
        return () => window.clearInterval(timer);
    }, []);
    const loadFolder = (target: Location, index: number, cursor: ProjectFileCursor | null): void => {
        const bridge = window.veraDesktop;
        if (bridge?.projects === undefined) {
            setFilesFailure("Projects are not available in this window.");
            return;
        }
        filesGeneration.current += 1;
        const mine = filesGeneration.current;
        setFilesLoading(true);
        setFilesFailure(undefined);
        void bridge.projects("list-files", {
            project_id: project.id,
            folder: target.folder,
            limit: FILE_PAGE_SIZE,
            ...(cursor === null ? {} : { cursor }),
        }).then((reply) => {
            if (mine !== filesGeneration.current) return;
            if (!reply.ok) {
                setFilesFailure(reply.reason);
                setFilesLoading(false);
                return;
            }
            const page = parseProjectFiles(reply.value);
            if (page === undefined) {
                setFilesFailure("The project files could not be read.");
                setFilesLoading(false);
                return;
            }
            setFileList({
                folder: page.folder,
                root: page.root,
                files: page.files,
                total: page.total,
                next: page.next_cursor,
                truncated: page.truncated,
            });
            setFilePage(index);
            setFilesLoading(false);
        }).catch(() => {
            if (mine !== filesGeneration.current) return;
            setFilesFailure("The project files could not be read.");
            setFilesLoading(false);
        });
    };
    const enterFolder = (root: ProjectFileRoot): void => {
        const target = { root, folder: root.path };
        setLocation(target);
        setFileList(EMPTY_FILE_LIST);
        setFilePage(0);
        fileCursors.current = [null];
        loadFolder(target, 0, null);
    };
    const leaveFolder = (): void => {
        filesGeneration.current += 1;
        setLocation(undefined);
        setFileList(EMPTY_FILE_LIST);
        setFilePage(0);
        fileCursors.current = [null];
        setFilesFailure(undefined);
    };
    const goBack = (): void => {
        if (location === undefined) return;
        const parent = parentPath(location.folder, location.root.path);
        if (parent === undefined) {
            leaveFolder();
            return;
        }
        const target = { root: location.root, folder: parent };
        setLocation(target);
        setFileList(EMPTY_FILE_LIST);
        setFilePage(0);
        fileCursors.current = [null];
        loadFolder(target, 0, null);
    };
    const loadFilePage = (index: number): void => {
        if (location === undefined || index < 0 || filesLoading) return;
        const known = fileCursors.current;
        let cursor = known[index];
        if (cursor === undefined) {
            if (index !== known.length || fileList.next === null) return;
            cursor = fileList.next;
            fileCursors.current = [...known, cursor];
        }
        loadFolder(location, index, cursor);
    };
    const revealInFinder = (path: string, fail: (reason: string) => void): void => {
        const bridge = window.veraDesktop;
        if (bridge?.revealFolder === undefined) {
            fail("The folder cannot be opened in this window.");
            return;
        }
        void bridge.revealFolder(path).then((opened) => {
            if (!opened) fail("The folder could not be opened.");
        }).catch(() => fail("The folder could not be opened."));
    };
    const addFolder = async (): Promise<void> => {
        const bridge = window.veraDesktop;
        if (bridge?.chooseFolder === undefined) {
            setFolderFailure("The folder picker is not available.");
            return;
        }
        setFolderFailure(undefined);
        let picked: string | undefined;
        try {
            picked = await bridge.chooseFolder();
        } catch {
            setFolderFailure("The folder picker could not open.");
            return;
        }
        if (picked === undefined) return;
        setFolderBusy(true);
        const result = await addProjectFolder(project.id, picked);
        setFolderBusy(false);
        if (!result.ok) setFolderFailure(result.reason);
    };
    const removeFolder = async (folder: string): Promise<void> => {
        setFolderBusy(true);
        const result = await removeProjectFolder(project.id, folder);
        setFolderBusy(false);
        setRemoving(undefined);
        if (!result.ok) setFolderFailure(result.reason);
    };
    const openProjectFile = (entry: ProjectFileEntry): void => {
        if (location === undefined || fileList.folder === undefined) return;
        const path = childPath(fileList.folder, entry.name);
        if (entry.kind === "folder") {
            const target = { root: location.root, folder: path };
            setLocation(target);
            setFileList(EMPTY_FILE_LIST);
            setFilePage(0);
            fileCursors.current = [null];
            loadFolder(target, 0, null);
            return;
        }
        openFileInFiles(workbench, coordinatorId, path);
    };
    const startDescriptionEdit = (): void => {
        setDescriptionDraft(description ?? "");
        setDescriptionSaveFailure(undefined);
        setEditingDescription(true);
    };
    const cancelDescriptionEdit = (): void => {
        if (savingDescription) return;
        setEditingDescription(false);
        setDescriptionSaveFailure(undefined);
    };
    const saveDescription = async (): Promise<void> => {
        if (savingDescription || descriptionVersion === undefined) return;
        const bridge = window.veraDesktop;
        if (bridge?.projects === undefined) {
            setDescriptionSaveFailure("Projects are not available in this window.");
            return;
        }
        setSavingDescription(true);
        setDescriptionSaveFailure(undefined);
        try {
            const reply = await bridge.projects("set-description", {
                project_id: project.id,
                text: descriptionDraft,
                base_version: descriptionVersion,
            });
            if (!reply.ok) {
                if (reply.reason.startsWith(STALE_DESCRIPTION_PREFIX)) {
                    const reread = await bridge.projects("get-description", { project_id: project.id });
                    if (reread.ok) {
                        const current = parseProjectDescription(reread.value);
                        if (current !== undefined) {
                            setDescription(current.text);
                            setDescriptionVersion(current.version);
                        }
                    }
                    setDescriptionSaveFailure(STALE_DESCRIPTION_MESSAGE);
                    setSavingDescription(false);
                    return;
                }
                setDescriptionSaveFailure(reply.reason);
                setSavingDescription(false);
                return;
            }
            const parsed = parseProjectDescriptionWrite(reply.value);
            if (parsed === undefined) {
                setDescriptionSaveFailure("The project description could not be saved.");
                setSavingDescription(false);
                return;
            }
            setDescription(descriptionDraft);
            setDescriptionVersion(parsed.version);
            setSavingDescription(false);
            setEditingDescription(false);
        } catch {
            setDescriptionSaveFailure("The project description could not be saved.");
            setSavingDescription(false);
        }
    };
    const artifactsPage = links.annex?.pages.find((page) => page.path === ARTIFACTS_PAGE);
    const openArtifact = (artifact: ArtifactListing): void => {
        if (artifactsPage === undefined) return;
        clearProjectPanel();
        const query = new URLSearchParams({ session: artifact.sessionId, artifact: artifact.name });
        openAnnexPath(workbench, artifactsPage, `${ARTIFACTS_PAGE}?${query.toString()}`, "rightPane", "rightPane");
    };
    const rows = useMemo<Row[]>(() => {
        if (location !== undefined) {
            return fileList.files.map((entry) => ({
                kind: "file" as const,
                key: `file:${entry.name}`,
                name: entry.name,
                edited: entry.modified_at,
                entry,
            })).sort((left, right) => right.edited - left.edited || left.name.localeCompare(right.name));
        }
        const listing: Row[] = [
            ...artifacts.map((artifact) => ({
                kind: "artifact" as const,
                key: `artifact:${artifact.sessionId}/${artifact.name}`,
                name: artifact.title,
                edited: artifact.updatedAt,
                artifact,
            })),
            ...roots.map((root) => ({
                kind: "root" as const,
                key: `root:${root.path}`,
                name: root.name,
                edited: 0,
                root,
            })),
        ];
        return listing.sort((left, right) => right.edited - left.edited || left.name.localeCompare(right.name));
    }, [artifacts, roots, location, fileList.files]);
    const busyLabel = folderBusy && removing === undefined ? "Adding..." : "Add folder";
    const breadcrumb = location === undefined ? [] : pathParts(location.folder, location.root.path);
    const listFailure = location === undefined ? (rootsFailure ?? artifactFailure) : filesFailure;
    return <div className="context-panel">
        <div className="context-scroll">
            <section className="project-context-title" data-context-section="title">
                <h3 className="context-section-title">Project</h3>
                <div className="project-context-title-row">
                    <span className="project-context-name">{project.title}</span>
                    <button type="button" className="ghost-btn" onClick={() => setRenaming(true)}>Rename</button>
                </div>
            </section>
            <section className="project-instructions" data-context-section="instructions">
                <div className="context-section-head">
                    <h3 className="context-section-title">Instructions</h3>
                    {description !== undefined && !editingDescription
                        ? <button type="button" className="ghost-btn" onClick={startDescriptionEdit}>Edit</button>
                        : null}
                </div>
                {editingDescription
                    ? <div className="project-description-edit">
                        <textarea
                            className="request-textarea project-description-input"
                            aria-label="Project description"
                            value={descriptionDraft}
                            disabled={savingDescription}
                            onChange={(event) => {
                                setDescriptionDraft(event.target.value);
                                setDescriptionSaveFailure(undefined);
                            }}
                        />
                        {descriptionSaveFailure === undefined
                            ? null
                            : <p className="context-error" role="alert">{descriptionSaveFailure}</p>}
                        <div className="project-description-actions">
                            <button type="button" className="ghost-btn" disabled={savingDescription}
                                onClick={cancelDescriptionEdit}>Cancel</button>
                            <button type="button" className="ghost-btn" disabled={savingDescription}
                                onClick={() => void saveDescription()}>
                                {savingDescription ? "Saving…" : "Save"}
                            </button>
                        </div>
                    </div>
                    : description === undefined
                        ? <p className="context-muted">{descriptionFailure ?? "Loading instructions."}</p>
                        : <div className="project-instructions-text"><Markdown text={description} document /></div>}
            </section>
            <section className="project-folders" data-context-section="folders">
                <h3 className="context-section-title">Folders</h3>
                {folderState.status === "loading"
                    ? <p className="context-muted">Loading folders.</p>
                    : folderState.status === "error"
                        ? <p className="context-muted">{folderState.reason ?? "The project folders could not be read."}</p>
                        : folders.length === 0
                            ? <p className="context-muted">This project works in its own files folder.</p>
                            : <ul className="project-folder-list">
                                {folders.map((folder) => <li className="project-folder" key={folder}>
                                    <button type="button" className="project-folder-path" title={folder}
                                        onClick={() => revealInFinder(folder, setFolderFailure)}>
                                        {shortenPath(folder)}
                                    </button>
                                    <button type="button" className="ghost-btn project-folder-remove"
                                        aria-label={`Remove ${shortenPath(folder)}`} title="Remove folder"
                                        disabled={folderBusy} onClick={() => setRemoving(folder)}>
                                        Remove
                                    </button>
                                </li>)}
                            </ul>}
                {removing !== undefined ? <div className="project-folder-confirm" role="alertdialog"
                    aria-label={`Remove ${shortenPath(removing)}`}>
                    <p>Remove {shortenPath(removing)} from this project? The project's permission to start threads
                        there is revoked now. Threads already running there are not stopped. New threads there will
                        need approval.</p>
                    <div className="project-folder-confirm-actions">
                        <button type="button" className="ghost-btn" disabled={folderBusy}
                            onClick={() => setRemoving(undefined)}>Cancel</button>
                        <button type="button" className="ghost-btn project-folder-confirm-remove" disabled={folderBusy}
                            onClick={() => void removeFolder(removing)}>
                            {folderBusy ? "Removing..." : "Remove"}
                        </button>
                    </div>
                </div> : null}
                <div className="project-folder-controls">
                    <button type="button" className="ghost-btn" disabled={folderBusy || folders.length >= MAX_PROJECT_FOLDERS}
                        title={folders.length >= MAX_PROJECT_FOLDERS
                            ? `A project lists at most ${MAX_PROJECT_FOLDERS} folders.`
                            : undefined}
                        onClick={() => void addFolder()}>
                        {busyLabel}
                    </button>
                </div>
                {folderFailure !== undefined ? <p className="context-error" role="alert">{folderFailure}</p> : null}
            </section>
            <section className="project-pinned" data-context-section="pinned">
                <h3 className="context-section-title">Pinned</h3>
                <div className="project-pinned-drop" aria-disabled="true" title="Pinning files is not available yet">
                    Drop files to pin
                </div>
            </section>
            <section className="project-files" data-context-section="files">
                {location !== undefined ? <div className="project-files-location">
                    <button type="button" className="ghost-btn project-files-back" onClick={goBack}>
                        Back
                    </button>
                    <span className="project-files-breadcrumb" title={location.folder}>
                        <button type="button" className="project-files-link" onClick={leaveFolder}>{location.root.name}</button>
                        {breadcrumb.map((part) => <span key={part} className="project-files-crumb"> / {part}</span>)}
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
                            ? (rootsLoading ? "Loading files." : "No files yet.")
                            : (filesLoading ? "Loading files." : "Empty folder.")}</p>
                ) : (
                    <ul className="project-file-list">
                        {rows.map((row) => <li key={row.key}>
                            {row.kind === "artifact" ? <button type="button" className="project-file-row"
                                onClick={() => openArtifact(row.artifact)}
                                disabled={artifactsPage === undefined} title={row.artifact.title}>
                                <span className="project-file-name">
                                    <span className="project-file-title">{row.artifact.title}</span>
                                    <span className="project-file-kind">Artifact</span>
                                </span>
                                <span className="project-file-edited">{relativeTime(row.artifact.updatedAt, now)}</span>
                            </button> : row.kind === "root" ? <button type="button" className="project-file-row"
                                onClick={() => enterFolder(row.root)}
                                title={row.root.path}>
                                <span className="project-file-name">
                                    <span className="project-file-title">{row.name}</span>
                                    <span className="project-file-kind">
                                        {row.root.kind === "files" ? "Project files" : "Project folder"}
                                    </span>
                                </span>
                                <span className="project-file-edited" />
                            </button> : <button type="button" className="project-file-row"
                                onClick={() => openProjectFile(row.entry)}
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
                {location !== undefined && (filePage > 0 || fileList.next !== null) ? <div className="project-files-pager">
                    <button type="button" className="project-files-page" disabled={filesLoading || filePage === 0}
                        onClick={() => loadFilePage(filePage - 1)}>
                        Previous page
                    </button>
                    <button type="button" className="project-files-page" disabled={filesLoading || fileList.next === null}
                        onClick={() => loadFilePage(filePage + 1)}>
                        {filesLoading ? "Loading..." : "Next page"}
                    </button>
                </div> : null}
                {location !== undefined && fileList.truncated && fileList.next === null ? <p className="context-muted project-files-note">
                    The list is partial: this folder has more than 20,000 entries. Only the first 20,000 read
                    are listed, newest first among them.{" "}
                    <button type="button" className="project-files-link"
                        onClick={() => {
                            if (fileList.folder !== undefined) revealInFinder(fileList.folder, setFilesFailure);
                        }}>
                        Open the folder in Finder
                    </button>{" "}
                    to see the rest.
                </p> : null}
            </section>
        </div>
        {renaming ? <RenameProjectDialog project={project} onClose={() => setRenaming(false)} /> : null}
    </div>;
}
