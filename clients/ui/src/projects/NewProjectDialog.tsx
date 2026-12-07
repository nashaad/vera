import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";

import { PlusIcon } from "../components/Icons.tsx";
import { rememberedNewChatFolder } from "../composer/newChatFolder.ts";
import { folderChoices } from "../composer/rules.ts";
import { useExistingFolders } from "../composer/useExistingFolders.ts";
import { useFolderMissing } from "../composer/useFolderMissing.ts";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import type { HomeRoute } from "../pages/routes.ts";
import { MAX_FOLDER_CHECKS, type DesktopBridge } from "../protocol/bridge.ts";
import type { ProjectSummary } from "../protocol/projects.ts";
import type { SessionRow } from "../protocol/sessions.ts";
import { createProjectRunner, defaultProjectFolder, MISSING_FOLDER_ERROR, type CreatedProjectRef, type ProjectCreationRunner } from "./create.ts";
import { reloadProjects } from "./store.ts";

const NO_FOLDER_BRIDGE = { existingFolders: async () => [], onEvent: () => () => {} } as unknown as DesktopBridge;

export interface NewProjectDialogProps {
    readonly bridge: DesktopBridge | undefined;
    readonly rows: readonly SessionRow[];
    readonly draftRoute: HomeRoute | undefined;
    readonly onCreated: (project: ProjectSummary, agentId: string, workspace: string) => void;
    readonly onClose: () => void;
    readonly onProjectsChanged?: () => void;
}

export function NewProjectDialog({
    bridge,
    rows,
    draftRoute,
    onCreated,
    onClose,
    onProjectsChanged = reloadProjects,
}: NewProjectDialogProps) {
    const startFolder = draftRoute?.folder;
    const remembered = useMemo(() => rememberedNewChatFolder(draftRoute, startFolder), [draftRoute, startFolder]);
    const [title, setTitle] = useState("");
    const [ask, setAsk] = useState("");
    const [folder, setFolder] = useState(() => remembered ?? "");
    const [folderTouched, setFolderTouched] = useState(false);
    const [problem, setProblem] = useState<string | undefined>(undefined);
    const [busy, setBusy] = useState(false);
    const [createdProject, setCreatedProject] = useState<CreatedProjectRef | undefined>(undefined);

    const mounted = useRef(true);
    const busyRef = useRef(false);
    const titleRef = useRef<HTMLInputElement>(null);
    const runnerRef = useRef<ProjectCreationRunner | undefined>(undefined);
    const changedRef = useRef(onProjectsChanged);
    changedRef.current = onProjectsChanged;

    if (runnerRef.current === undefined) {
        runnerRef.current = createProjectRunner({
            client: bridge,
            onProjectsChanged: () => changedRef.current(),
        });
    }

    useEffect(() => {
        mounted.current = true;
        titleRef.current?.focus();
        return () => { mounted.current = false; };
    }, []);

    const rowCandidates = useMemo(
        () => folderChoices(rows, MAX_FOLDER_CHECKS).map((choice) => choice.folder),
        [rows],
    );
    const candidates = useMemo(() => {
        const next: string[] = [];
        const add = (path: string | undefined): void => {
            if (path === undefined || path.length === 0 || next.includes(path)) return;
            if (next.length < MAX_FOLDER_CHECKS) next.push(path);
        };
        add(folder);
        add(remembered);
        for (const path of rowCandidates) add(path);
        return next;
    }, [folder, remembered, rowCandidates]);

    const existing = useExistingFolders(bridge ?? NO_FOLDER_BRIDGE, candidates);
    const fallbackFolder = useMemo(
        () => defaultProjectFolder({ draftRoute, startFolder, rows, existing }),
        [draftRoute, startFolder, rows, existing],
    );

    useEffect(() => {
        if (remembered !== undefined || folderTouched || fallbackFolder === "") return;
        setFolder(fallbackFolder);
    }, [remembered, folderTouched, fallbackFolder]);

    const folderReady = folder.length > 0 && existing.has(folder);
    const folderMissing = useFolderMissing(bridge ?? NO_FOLDER_BRIDGE, folder, false);

    const closeIfIdle = useCallback(() => {
        if (!busyRef.current) onClose();
    }, [onClose]);

    const browseFolder = async (): Promise<void> => {
        if (bridge === undefined || busyRef.current) return;
        const picked = await bridge.chooseFolder();
        if (!mounted.current || picked === undefined) return;
        setFolderTouched(true);
        setFolder(picked);
        setProblem(undefined);
    };

    const submit = async (): Promise<void> => {
        const runner = runnerRef.current;
        if (runner === undefined || busyRef.current || !folderReady) return;
        busyRef.current = true;
        setBusy(true);
        setProblem(undefined);
        try {
            const outcome = await runner.submit({ title, ask, folder });
            if (!mounted.current) return;
            if (outcome.ok) {
                busyRef.current = false;
                onClose();
                onCreated(outcome.project, outcome.agentId, outcome.workspace);
                return;
            }
            if (outcome.created !== undefined) setCreatedProject(outcome.created);
            if (outcome.stage !== "busy") setProblem(outcome.message);
        } finally {
            busyRef.current = false;
            if (mounted.current) setBusy(false);
        }
    };

    const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>): void => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        void submit();
    };

    const actionLabel = createdProject === undefined ? "Create" : "Start coordinator";

    return (
        <OverlaySheet
            title="New project"
            Icon={PlusIcon}
            name="new-project"
            onClose={closeIfIdle}
            onEscape={closeIfIdle}
            foot={
                <>
                    <button
                        type="button"
                        className="session-button"
                        disabled={busy}
                        onClick={closeIfIdle}
                    >
                        Cancel
                    </button>
                    <button
                        type="button"
                        className="session-button session-button-primary"
                        disabled={busy || !folderReady}
                        aria-busy={busy || undefined}
                        onClick={() => void submit()}
                    >
                        {actionLabel}
                    </button>
                </>
            }
        >
            <div className="project-dialog-form">
                <label className="project-dialog-field">
                    <span className="request-label">Title</span>
                    <input
                        ref={titleRef}
                        className="request-input"
                        type="text"
                        placeholder="Project title"
                        value={title}
                        disabled={busy || createdProject !== undefined}
                        onChange={(event) => {
                            setTitle(event.target.value);
                            setProblem(undefined);
                        }}
                        onKeyDown={submitOnEnter}
                    />
                </label>
                <label className="project-dialog-field">
                    <span className="request-label">Ask</span>
                    <textarea
                        className="request-textarea project-dialog-ask"
                        rows={4}
                        placeholder="Optional goal or instructions for the coordinator"
                        value={ask}
                        disabled={busy || createdProject !== undefined}
                        onChange={(event) => {
                            setAsk(event.target.value);
                            setProblem(undefined);
                        }}
                    />
                </label>
                <div className="project-dialog-field">
                    <label className="request-label" htmlFor="project-dialog-folder">Folder</label>
                    <div className="project-dialog-folder-row">
                        <input
                            id="project-dialog-folder"
                            className="request-input"
                            type="text"
                            placeholder="Choose a folder"
                            value={folder}
                            disabled={busy}
                            onChange={(event) => {
                                setFolderTouched(true);
                                setFolder(event.target.value);
                                setProblem(undefined);
                            }}
                            onKeyDown={submitOnEnter}
                        />
                        <button
                            type="button"
                            className="session-button"
                            disabled={busy || bridge === undefined}
                            onClick={() => void browseFolder()}
                        >
                            Browse…
                        </button>
                    </div>
                </div>
                {problem !== undefined ? (
                    <p className="session-notice session-notice-error" role="alert">{problem}</p>
                ) : folderMissing ? (
                    <p className="session-notice session-notice-error" role="status" data-folder-problem="true">{MISSING_FOLDER_ERROR}</p>
                ) : null}
            </div>
        </OverlaySheet>
    );
}
