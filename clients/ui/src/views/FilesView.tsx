import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { CollapseIcon, SidebarRightIcon, XIcon } from "../components/Icons.tsx";
import { shortenPath } from "../components/homePath.ts";
import { CHAT_FOLDER_LABEL } from "../protocol/sessionGroups.ts";
import { FILES_FIND_COMMAND, FILES_SAVE_COMMAND } from "../commands/keys.ts";
import { useNewChatFolder } from "../composer/newChatFolder.ts";
import { useRouter } from "../pages/router.tsx";
import { useProjectSession } from "../projects/followSession.ts";
import { useProjectFolders } from "../projects/record.ts";
import { useProjectRoots, type ProjectRootsState } from "../projects/roots.ts";
import { useProjectView } from "../projects/selection.ts";
import { subscribeFileOpen } from "../session/fileOpen.ts";
import { windowsAbsolutePath } from "../session/windows-paths.ts";
import { FilesTree, type FilesTreeModel } from "../session/FilesTree.tsx";
import type { FileTreeDirectoryHandle, FileTreeSearchMode } from "@pierre/trees";
import { Sash } from "../workbench/Sash.tsx";
import { ViewWindowFillButton } from "../workbench/WindowFillButton.tsx";
import { CORE_VIEWS } from "../registry/core.ts";
import { usePaneContextProvider } from "../workbench/pane-context.tsx";
import { filePaneContext } from "./pane-context-snapshot.ts";
import { useViewMenu } from "../workbench/view-menu.tsx";
import { useWorkbench } from "../workbench/context.tsx";
import type { FileEditRead, FileEditSave } from "../protocol/bridge.ts";
import type { ViewProps } from "./env.tsx";
import { FilePreview, type FileEditNotice } from "./FilePreview.tsx";
import { pathUnder, previewFolderFor } from "./files.ts";
import { filesSource, type FolderFilesSource } from "./files-source.ts";
import { FileTabsBar } from "./FileTabsBar.tsx";
import { registerFocusedTabClose } from "../commands/focused-tab-close.ts";
import { CompareWithDiskSheet, CloseDirtyFilesSheet } from "./FileDraftSheets.tsx";
import { ContextMenu } from "../workbench/ContextMenu.tsx";
import { runTreeAction, treeActionEntries } from "../session/tree-actions.ts";
import { FilesMenu } from "./FilesMenu.tsx";
import { configFileOpen } from "../overlays/store.ts";
import { clampFilesTree, filesSplitBounds } from "./files-split.ts";
import {
    DEFAULT_FILE_MENU_SETTINGS,
    dirtyFileTabs,
    fileTabDirty,
    fileTabLabels,
} from "./file-tabs.ts";
import {
    activateDraftTab,
    advanceCleanDraft,
    changeDraftText,
    closeAllDraftTabs,
    closeDraftTab,
    draftBytes,
    draftTabCurrent,
    draftText,
    fileDraftSession,
    fileTabsSnapshot,
    holdDraftSession,
    openDraftTab,
    saveDraft,
    setDraftTabMode,
    startDraft,
    subscribeFileDrafts,
} from "./file-drafts.ts";

export function FilesView({ visible }: ViewProps) {
    const { route } = useRouter();
    const session = useProjectSession();
    const newChat = useNewChatFolder();
    const rightPane = useWorkbench().layout.locations.rightPane;
    const projectView = useProjectView();
    const project = projectView !== undefined && session?.agentId !== undefined
        && (projectView.project.sessions ?? []).some((entry) => entry.id === session.agentId)
        ? projectView.project
        : undefined;
    const roots = useProjectRoots(project?.id, (useProjectFolders(project?.id).folders ?? []).join("\n"));
    const source = filesSource(route, session, newChat, rightPane);
    if (source.kind === "empty") return <p className="view-empty">{source.reason}</p>;
    const key = source.kind === "session" ? `${source.session.agentId}:${source.folder}` : JSON.stringify(["new-chat", source.folder]);
    return <FolderFiles key={key} source={source} draftKey={key} visible={visible} roots={roots} />;
}

interface FolderFilesProps {
    readonly source: FolderFilesSource;
    readonly draftKey: string;
    readonly visible: boolean;
    readonly roots: ProjectRootsState;
}

interface Closing {
    readonly paths: readonly string[];
    readonly all: boolean;
    readonly busy: boolean;
    readonly error?: string;
    readonly conflictPath?: string;
}

function collapseAll(model: FilesTreeModel | undefined): void {
    if (model === undefined) return;
    for (const row of model.getVisibleRows(0, model.getVisibleCount())) {
        if (row.kind === "directory") {
            const item = model.getItem(row.path);
            if (item?.isDirectory()) (item as FileTreeDirectoryHandle).collapse();
        }
    }
}

function FolderFiles({ source, draftKey, visible, roots }: FolderFilesProps) {
    const viewMenu = useViewMenu();
    const { bridge, folder } = source;
    const session = source.kind === "session" ? source.session : undefined;
    const [activeRoot, setActiveRoot] = useState(folder);
    const effectiveFolder = activeRoot;
    const draftSession = fileDraftSession(draftKey, session?.agentId, effectiveFolder);
    const fileTabs = useSyncExternalStore(subscribeFileDrafts, () => fileTabsSnapshot(draftSession));
    const [settings, setSettings] = useState(DEFAULT_FILE_MENU_SETTINGS);
    const [target, setTarget] = useState<{ readonly path: string; readonly line: number; readonly request: number }>();
    const [treeShown, setTreeShown] = useState(true);
    const [treeModel, setTreeModel] = useState<FilesTreeModel | undefined>();
    const [collapseVersion, setCollapseVersion] = useState(0);
    const [treeRefresh, setTreeRefresh] = useState(0);
    const [searchMode, setSearchMode] = useState<FileTreeSearchMode>("hide-non-matches");
    const [treeMenu, setTreeMenu] = useState<{ readonly path: string; readonly x: number; readonly y: number }>();
    const [treeWidth, setTreeWidth] = useState<number | undefined>();
    const [size, setSize] = useState({ width: 0, space: 4 });
    const [notice, setNotice] = useState<FileEditNotice & { readonly path: string }>();
    const [saving, setSaving] = useState<string>();
    const [closing, setClosing] = useState<Closing>();
    const [compare, setCompare] = useState<{ readonly path: string; readonly diskText: string }>();
    const [findRequest, setFindRequest] = useState(0);
    const [reloadVersion, setReloadVersion] = useState(0);
    const split = useRef<HTMLDivElement>(null);
    const root = useRef<HTMLDivElement>(null);
    const closeActive = useRef<() => boolean>(() => false);
    const requests = useRef(0);
    const saveActive = useRef<() => void>(() => {});
    const savingShortcut = useRef<string | undefined>(undefined);
    const tabsRef = useRef(fileTabs);
    tabsRef.current = fileTabs;

    const openFile = useCallback((path: string, keep: boolean, line?: number) => {
        openDraftTab(draftSession, path, { preview: settings.previewTabs, keep, line });
        if (line !== undefined && Number.isInteger(line) && line > 0) {
            requests.current += 1;
            setTarget({ path, line, request: requests.current });
        } else {
            setTarget(undefined);
        }
    }, [draftSession, settings.previewTabs]);
    useEffect(() => holdDraftSession(draftSession), [draftSession]);
    useEffect(() => {
        const element = split.current;
        if (element === null) return undefined;
        const update = (): void => {
            const space = Number.parseFloat(getComputedStyle(element).getPropertyValue("--vera-space")) || 4;
            setSize({ width: element.clientWidth, space });
        };
        const observer = new ResizeObserver(update);
        observer.observe(element);
        update();
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        if (session === undefined) return undefined;
        return subscribeFileOpen(session.agentId, (path, line) => openFile(path, true, line));
    }, [session?.agentId, openFile]);
    useEffect(() => window.veraDesktop?.onEvent((event) => {
        if (event.type !== "command" || configFileOpen()) return;
        if (event.id === FILES_FIND_COMMAND) setFindRequest((value) => value + 1);
        if (event.id === FILES_SAVE_COMMAND) saveActive.current();
    }), []);
    const bounds = filesSplitBounds(size.width, size.space);
    const effectiveWidth = clampFilesTree(treeWidth ?? bounds.defaultWidth, bounds);
    const running = session !== undefined && session.watch.status !== "idle";
    const opened = fileTabs.activePath ?? undefined;
    const openedTab = fileTabs.tabs.find((tab) => tab.path === opened);
    const openedDraft = opened === undefined ? undefined : draftText(draftSession, opened);
    usePaneContextProvider(opened === undefined ? undefined : () => {
        const tabs = fileTabsSnapshot(draftSession);
        const path = tabs.activePath;
        if (path === null) return undefined;
        const tab = tabs.tabs.find((entry) => entry.path === path);
        return filePaneContext(path, tab !== undefined && fileTabDirty(tab));
    });
    const onCleanDisk = useCallback((read: Extract<FileEditRead, { readonly ok: true }>) => {
        if (opened !== undefined) advanceCleanDraft(draftSession, opened, read);
    }, [draftSession, opened]);

    const beginEdit = async (path: string): Promise<void> => {
        if (session === undefined) return;
        const tab = tabsRef.current.tabs.find((entry) => entry.path === path);
        if (tab === undefined || tab.editing) return;
        const read = await session.bridge.readFileForEdit(session.agentId, path);
        if (!draftTabCurrent(draftSession, path, tab)) return;
        if (!read.ok) {
            setNotice({ path, kind: "error", reason: read.reason });
            return;
        }
        if (!startDraft(draftSession, path, read)) {
            setNotice({ path, kind: "error", reason: "Open drafts are at the 8 MiB edit budget. Close another edited file before editing this one." });
            return;
        }
        setNotice(undefined);
    };

    const savePath = async (path: string): Promise<{ readonly kind: "saved" | "conflict" | "error"; readonly reason?: string }> => {
        setSaving(path);
        const result: FileEditSave = await saveDraft(draftSession, path);
        setSaving((current) => current === path ? undefined : current);
        if (result.ok) {
            setReloadVersion((value) => value + 1);
            setTreeRefresh((value) => value + 1);
            setNotice((current) => current?.path === path ? undefined : current);
            return { kind: "saved" };
        }
        setNotice({
            path,
            kind: result.kind,
            reason: result.reason,
            ...(result.kind === "conflict" && result.disk !== undefined ? { disk: result.disk } : {}),
        });
        return { kind: result.kind, reason: result.reason };
    };

    saveActive.current = (): void => {
        const path = tabsRef.current.activePath ?? undefined;
        const tab = path === undefined ? undefined : tabsRef.current.tabs.find((entry) => entry.path === path);
        if (path === undefined || tab?.draft === undefined || !fileTabDirty(tab) || tab.draft.overBudget
            || saving === path || savingShortcut.current === path) return;
        savingShortcut.current = path;
        void savePath(path).finally(() => {
            if (savingShortcut.current === path) savingShortcut.current = undefined;
        });
    };

    const finishClose = (paths: readonly string[]): void => {
        if (target !== undefined && paths.includes(target.path)) setTarget(undefined);
        setNotice((current) => current !== undefined && paths.includes(current.path) ? undefined : current);
        for (const path of paths) closeDraftTab(draftSession, path);
    };

    const closeTab = (path: string): void => {
        const tab = tabsRef.current.tabs.find((entry) => entry.path === path);
        if (tab === undefined) return;
        if (fileTabDirty(tab)) {
            setClosing({ paths: [path], all: false, busy: false });
            return;
        }
        if (tabsRef.current.tabs.length === 1) setTreeShown(true);
        finishClose([path]);
    };

    // While a prompt is open the key does nothing; closing the focused editor would drop focus, so the root keeps it.
    closeActive.current = () => {
        if (closing !== undefined || compare !== undefined) return true;
        const path = tabsRef.current.activePath;
        if (path === null || path === undefined) return false;
        closeTab(path);
        root.current?.focus({ preventScroll: true });
        return true;
    };

    useEffect(() => {
        const element = root.current;
        return element === null ? undefined : registerFocusedTabClose(element, () => closeActive.current());
    }, []);

    const closeAll = (): void => {
        closeAllDraftTabs(draftSession);
        setTarget(undefined);
        setNotice(undefined);
        setTreeShown(true);
    };

    const requestCloseAll = (): void => {
        const dirty = dirtyFileTabs(tabsRef.current).map((tab) => tab.path);
        if (dirty.length === 0) {
            closeAll();
            return;
        }
        setClosing({ paths: dirty, all: true, busy: false });
    };

    const saveClosing = async (value: Closing): Promise<void> => {
        setClosing({ ...value, busy: true, error: undefined, conflictPath: undefined });
        for (const path of value.paths) {
            const tab = tabsRef.current.tabs.find((entry) => entry.path === path);
            if (tab === undefined || !fileTabDirty(tab)) continue;
            const result = await savePath(path);
            if (result.kind !== "saved") {
                setClosing({
                    ...value,
                    busy: false,
                    error: result.reason ?? "This file could not be saved.",
                    ...(result.kind === "conflict" ? { conflictPath: path } : {}),
                });
                return;
            }
        }
        setClosing(undefined);
        if (value.all) closeAll();
        else finishClose(value.paths);
    };

    const compareConflict = (path: string): void => {
        const disk = notice?.path === path && notice.kind === "conflict" ? notice.disk : undefined;
        if (disk === undefined) return;
        if (closing !== undefined) setClosing(undefined);
        activateDraftTab(draftSession, path);
        setCompare({ path, diskText: disk.text });
    };

    const labels = fileTabLabels(fileTabs.tabs.map((tab) => tab.path));
    const labelFor = (path: string): string => labels.find((entry) => entry.path === path)?.label ?? pathUnder(effectiveFolder, path);
    // A file opened from another project folder keeps its own root so the read is confined there.
    const previewRoot = previewFolderFor({
        opened,
        folder: effectiveFolder,
        roots: roots.roots,
        rootsLoaded: roots.loaded,
    });

    const collapseTree = (): void => {
        collapseAll(treeModel);
        setCollapseVersion((version) => version + 1);
    };
    return (
        <div className="files-view" data-preview={opened !== undefined} ref={root} tabIndex={-1}>
            <FileTabsBar
                tabs={fileTabs.tabs}
                activePath={fileTabs.activePath}
                onActivate={(path) => {
                    setTarget(undefined);
                    activateDraftTab(draftSession, path);
                }}
                onKeep={(path) => openDraftTab(draftSession, path, { keep: true })}
                onClose={closeTab}
            />
            {fileTabs.notice === undefined ? null : <p className="file-preview-note" role="status">{fileTabs.notice}</p>}
            <div className="file-preview-bar" data-view-menu-header draggable={viewMenu?.headerDraggable === true}>
                <span className="file-preview-path" title={opened}>{opened ? pathUnder(effectiveFolder, opened) : "Files"}</span>
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Browse files"
                    title="Browse files"
                    aria-pressed={treeShown}
                    onClick={() => setTreeShown((shown) => !shown)}
                ><SidebarRightIcon /></button>
                <button type="button" className="icon-button" aria-label="Collapse all folders" title="Collapse all folders" onClick={collapseTree}><CollapseIcon /></button>
                <FilesMenu
                    treeShown={treeShown}
                    settings={settings}
                    hasTabs={fileTabs.tabs.length > 0}
                    onToggleTree={() => setTreeShown((shown) => !shown)}
                    onSettingsChange={(patch) => setSettings((current) => ({ ...current, ...patch }))}
                    onCloseAll={requestCloseAll}
                    searchMode={searchMode}
                    onSearchMode={setSearchMode}
                    onCollapseAll={collapseTree}
                />
                <ViewWindowFillButton view={CORE_VIEWS.files} />
                <button
                    type="button"
                    className="icon-button"
                    aria-label="Close files"
                    title="Close"
                    disabled={fileTabs.tabs.length === 0}
                    onClick={requestCloseAll}
                ><XIcon /></button>
            </div>
            <div className="files-split" data-tree-position={settings.treePosition} ref={split}>
                <div className="files-editor">
                    {opened === undefined ? null : previewRoot === undefined
                        ? <p className="file-preview-note" role="status">Loading file.</p>
                        : <FilePreview
                        key={opened}
                        bridge={bridge}
                        folder={previewRoot}
                        path={opened}
                        sessionId={session?.agentId}
                        visible={visible}
                        running={running}
                        mode={openedTab?.mode ?? "source"}
                        onModeChange={(mode) => setDraftTabMode(draftSession, opened, mode)}
                        wordWrap={settings.wordWrap}
                        scrollPastEnd={settings.scrollPastEnd}
                        tabSize={settings.tabSize}
                        targetLine={target?.path === opened ? target : undefined}
                        editing={openedTab?.editing === true}
                        dirty={openedTab !== undefined && fileTabDirty(openedTab)}
                        overBudget={openedTab?.draft?.overBudget === true}
                        draftText={openedDraft ?? ""}
                        draftSize={draftBytes(draftSession, opened) ?? 0}
                        sourceVersion={openedTab?.draft?.sourceVersion ?? 1}
                        saving={saving === opened}
                        notice={notice?.path === opened ? notice : undefined}
                        findRequest={findRequest}
                        reloadVersion={reloadVersion}
                        onBeginEdit={() => { void beginEdit(opened); }}
                        onSave={() => { void savePath(opened); }}
                        onDraftChange={(text) => changeDraftText(draftSession, opened, text)}
                        onCleanDisk={onCleanDisk}
                        onCompare={() => compareConflict(opened)}
                        onDismissNotice={() => setNotice(undefined)}
                    />}
                </div>
                {opened === undefined || !treeShown ? null : (
                    <Sash orientation="vertical" label="Files tree" value={effectiveWidth} min={bounds.min} max={bounds.max} direction={settings.treePosition === "left" ? 1 : -1}
                        onResize={(width) => setTreeWidth(clampFilesTree(width, bounds))} onReset={() => setTreeWidth(undefined)} />
                )}
                <div className="files-tree" hidden={!treeShown} style={size.width === 0 ? undefined : { flexBasis: effectiveWidth }}>
                    {session?.chat ? (
                        <p className="right-path">{CHAT_FOLDER_LABEL}</p>
                    ) : (
                        <p className="right-path" title={effectiveFolder}>{shortenPath(effectiveFolder)}</p>
                    )}
                    {roots.roots.length > 0 ? <div className="files-roots" role="group" aria-label="Project folders">
                        {roots.roots.map((root) => <button key={root.path} type="button" className="files-root"
                            data-on={root.path === effectiveFolder} title={root.path}
                            onClick={() => setActiveRoot(root.path)}>{root.name}</button>)}
                    </div> : null}
                    <FilesTree
                        bridge={bridge}
                        root={effectiveFolder}
                        visible={visible && treeShown}
                        running={running}
                        selected={opened}
                        onOpenFile={openFile}
                        searchMode={searchMode}
                        onModel={setTreeModel}
                        collapseVersion={collapseVersion}
                        refreshVersion={treeRefresh}
                        onContextMenu={(path, x, y) => setTreeMenu({ path, x, y })}
                    />
                </div>
            </div>
            {treeMenu === undefined ? null : (
                <ContextMenu
                    x={treeMenu.x}
                    y={treeMenu.y}
                    entries={treeActionEntries(
                        windowsAbsolutePath(treeMenu.path) ? treeMenu.path :
                        treeMenu.path.startsWith("/") ? treeMenu.path : `${effectiveFolder.replace(/[\\/]$/, "")}/${treeMenu.path}`,
                        treeMenu.path,
                    )}
                    onClose={() => setTreeMenu(undefined)}
                    onRun={(command) => {
                        if (windowsAbsolutePath(treeMenu.path)) {
                            runTreeAction(command, treeMenu.path, pathUnder(effectiveFolder, treeMenu.path), bridge);
                            return;
                        }
                        const absolute = treeMenu.path.startsWith("/") ? treeMenu.path : `${effectiveFolder.replace(/[\\/]$/, "")}/${treeMenu.path}`;
                        runTreeAction(command, absolute, pathUnder(effectiveFolder, absolute), bridge);
                    }}
                />
            )}
            {closing === undefined ? null : <CloseDirtyFilesSheet
                labels={closing.paths.map(labelFor)}
                busy={closing.busy}
                error={closing.error}
                onSave={() => { void saveClosing(closing); }}
                onDiscard={() => {
                    const paths = closing.paths;
                    setClosing(undefined);
                    if (closing.all) closeAll();
                    else finishClose(paths);
                }}
                onCancel={() => setClosing(undefined)}
                onCompare={closing.conflictPath === undefined ? undefined : () => compareConflict(closing.conflictPath!)}
            />}
            {compare === undefined ? null : <CompareWithDiskSheet
                path={compare.path}
                label={labelFor(compare.path)}
                diskText={compare.diskText}
                draftText={draftText(draftSession, compare.path) ?? ""}
                onClose={() => setCompare(undefined)}
            />}
        </div>
    );
}
