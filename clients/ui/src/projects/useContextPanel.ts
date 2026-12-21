import { useEffect, useRef, useState } from "react";

import { ARTIFACTS_PAGE } from "../overlays/search-open.ts";
import type { ArtifactListing } from "../protocol/palette-sources.ts";
import {
    parseProjectFiles,
    parseProjectRoots,
    type ProjectFileCursor,
    type ProjectFileEntry,
    type ProjectFileRoot,
    type ProjectSummary,
} from "../protocol/projects.ts";
import { openFileInFiles } from "../session/fileOpen.ts";
import { openPageServerPath } from "../pagepane/open.ts";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import { addProjectFolder, removeProjectFolder, useProjectFolders } from "./record.ts";
import type { ProjectPanelArtifactRow, ProjectPanelContext } from "./panel-protocol.ts";
import { clearProjectPanel } from "./selection.ts";
import { useProjectDescription } from "./useProjectDescription.ts";

const MAX_LISTED_ARTIFACTS = 50;
const FILE_PAGE_SIZE = 50;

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

export interface ContextPanelActions {
    addFolder(): void;
    requestRemoveFolder(folder: string): void;
    confirmRemoveFolder(folder: string): void;
    cancelRemoveFolder(): void;
    revealFolder(folder: string): void;
    enterRoot(path: string): void;
    enterFolder(path: string): void;
    leaveFolder(): void;
    goBack(): void;
    loadFilePage(page: number): void;
    openFile(path: string): void;
    openArtifact(sessionId: string, name: string): void;
    saveDescription(text: string, version: string): Promise<void>;
}

export interface ContextPanelModel {
    readonly context: ProjectPanelContext;
    readonly actions: ContextPanelActions;
}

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

export function pathParts(folder: string, root: string): readonly string[] {
    if (folder === root) return [];
    const relative = folder.startsWith(root) ? folder.slice(root.length).replace(/^[\\/]+/, "") : folder;
    return relative.split(/[\\/]+/).filter((part) => part.length > 0);
}

function artifactRow(artifact: ArtifactListing): ProjectPanelArtifactRow {
    return {
        sessionId: artifact.sessionId,
        name: artifact.name,
        title: artifact.title,
        updatedAt: artifact.updatedAt,
    };
}

// The Context tab's data and actions, independent of how it renders. The in-window panel and the
// snapshot producer both use this so neither reads the stores a second time.
export function useContextPanel(project: ProjectSummary, coordinatorId: string): ContextPanelModel {
    const workbench = useWorkbench();
    const links = usePageLinks();
    const description = useProjectDescription(project.id);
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
    const filesGeneration = useRef(0);
    const folderState = useProjectFolders(project.id);
    const folders = folderState.folders ?? [];
    const folderKey = folders.join("\n");
    useEffect(() => {
        setFolderFailure(undefined);
    }, [folderKey]);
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
    const openRoot = (root: ProjectFileRoot): void => {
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
    const enterPath = (path: string): void => {
        if (location === undefined) return;
        const target = { root: location.root, folder: path };
        setLocation(target);
        setFileList(EMPTY_FILE_LIST);
        setFilePage(0);
        fileCursors.current = [null];
        loadFolder(target, 0, null);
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
    const revealFolder = (folder: string): void => {
        const fail = location !== undefined && folder === location.folder ? setFilesFailure : setFolderFailure;
        revealInFinder(folder, fail);
    };
    const openFile = (path: string): void => {
        openFileInFiles(workbench, coordinatorId, path);
    };
    const artifactsPage = links.pageServer?.pages.find((page) => page.path === ARTIFACTS_PAGE);
    const openArtifact = (sessionId: string, name: string): void => {
        if (artifactsPage === undefined) return;
        clearProjectPanel();
        const query = new URLSearchParams({ session: sessionId, artifact: name });
        openPageServerPath(workbench, artifactsPage, `${ARTIFACTS_PAGE}?${query.toString()}`, "rightPane", "rightPane");
    };
    const enterRoot = (path: string): void => {
        const root = roots.find((candidate) => candidate.path === path);
        if (root !== undefined) openRoot(root);
    };

    return {
        context: {
            description: description.description,
            folders: {
                status: folderState.status,
                folders,
                ...(folderState.reason === undefined ? {} : { reason: folderState.reason }),
                busy: folderBusy,
                ...(folderFailure === undefined ? {} : { failure: folderFailure }),
                ...(removing === undefined ? {} : { removing }),
            },
            artifacts: {
                available: artifactsPage !== undefined,
                rows: artifacts.map(artifactRow),
                ...(artifactFailure === undefined ? {} : { failure: artifactFailure }),
            },
            roots: {
                rows: roots,
                loading: rootsLoading,
                ...(rootsFailure === undefined ? {} : { failure: rootsFailure }),
            },
            ...(location === undefined ? {} : {
                location: {
                    root: location.root,
                    folder: location.folder,
                    breadcrumb: pathParts(location.folder, location.root.path),
                },
            }),
            files: {
                rows: fileList.files,
                page: filePage,
                hasPreviousPage: filePage > 0,
                hasNextPage: fileList.next !== null,
                truncated: fileList.truncated,
                loading: filesLoading,
                ...(filesFailure === undefined ? {} : { failure: filesFailure }),
            },
        },
        actions: {
            addFolder: () => void addFolder(),
            requestRemoveFolder: (folder) => setRemoving(folder),
            confirmRemoveFolder: (folder) => void removeFolder(folder),
            cancelRemoveFolder: () => setRemoving(undefined),
            revealFolder,
            enterRoot,
            enterFolder: enterPath,
            leaveFolder,
            goBack,
            loadFilePage,
            openFile,
            openArtifact,
            saveDescription: description.saveDescription,
        },
    };
}
