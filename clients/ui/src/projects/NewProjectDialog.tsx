import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent } from "react";

import { PlusIcon, XIcon } from "../components/Icons.tsx";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";
import type { DesktopBridge } from "../protocol/bridge.ts";
import { MAX_PROJECT_FOLDERS, type ProjectSummary } from "../protocol/projects.ts";
import { createProjectRunner, FOLDER_LIMIT_ERROR, normalizeProjectFolders, projectCreateClientOf, type CreatedProjectRef, type ProjectCreationRunner } from "./create.ts";
import { reloadProjects } from "./store.ts";

export interface NewProjectDialogProps {
    readonly bridge: DesktopBridge | undefined;
    readonly onCreated: (project: ProjectSummary, agentId: string, workspace: string) => void;
    readonly onClose: () => void;
    readonly onProjectsChanged?: () => void;
}

export function NewProjectDialog({
    bridge,
    onCreated,
    onClose,
    onProjectsChanged = reloadProjects,
}: NewProjectDialogProps) {
    const [title, setTitle] = useState("");
    const [ask, setAsk] = useState("");
    const [folders, setFolders] = useState<readonly string[]>([]);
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
            client: projectCreateClientOf(bridge),
            onProjectsChanged: () => changedRef.current(),
        });
    }

    useEffect(() => {
        mounted.current = true;
        titleRef.current?.focus();
        return () => { mounted.current = false; };
    }, []);

    const closeIfIdle = (): void => {
        if (!busyRef.current) onClose();
    };

    const addFolders = (paths: readonly string[]): void => {
        const next = normalizeProjectFolders([...folders, ...paths]);
        if (next.length > MAX_PROJECT_FOLDERS) {
            setProblem(FOLDER_LIMIT_ERROR);
            return;
        }
        setFolders(next);
        setProblem(undefined);
    };

    const addFolder = async (): Promise<void> => {
        if (bridge === undefined || busyRef.current || createdProject !== undefined) return;
        const picked = await bridge.chooseFolder();
        if (!mounted.current || picked === undefined) return;
        addFolders([picked]);
    };

    const removeFolder = (folder: string): void => {
        if (busyRef.current || createdProject !== undefined) return;
        setFolders(folders.filter((entry) => entry !== folder));
        setProblem(undefined);
    };

    const dropFolders = (event: DragEvent<HTMLDivElement>): void => {
        event.preventDefault();
        if (bridge === undefined || busyRef.current || createdProject !== undefined) return;
        const paths = Array.from(event.dataTransfer.files)
            .map((file) => bridge.pathForFile(file))
            .filter((path): path is string => path !== undefined && path.length > 0);
        if (paths.length > 0) addFolders(paths);
    };

    const submit = async (): Promise<void> => {
        const runner = runnerRef.current;
        if (runner === undefined || busyRef.current) return;
        busyRef.current = true;
        setBusy(true);
        setProblem(undefined);
        try {
            const outcome = await runner.submit({ title, ask, folders });
            if (outcome.ok) {
                busyRef.current = false;
                if (mounted.current) onClose();
                onCreated(outcome.project, outcome.agentId, outcome.workspace);
                return;
            }
            if (!mounted.current) return;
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

    const editing = !busy && createdProject === undefined;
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
                        disabled={busy}
                        aria-busy={busy || undefined}
                        onClick={() => void submit()}
                    >
                        {actionLabel}
                    </button>
                </>
            }
        >
            <div className="project-dialog-form" onDragOver={(event) => event.preventDefault()} onDrop={dropFolders}>
                <label className="project-dialog-field">
                    <span className="request-label">Name</span>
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
                    <span className="request-label">Goal</span>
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
                    <span className="request-label">Folders</span>
                    {folders.length === 0 ? (
                        <p className="project-dialog-folders-empty">No folders. The project works in its own storage folder.</p>
                    ) : (
                        <ul className="project-dialog-folders">
                            {folders.map((folder) => (
                                <li className="project-dialog-folder" key={folder}>
                                    <span className="project-dialog-folder-path" title={folder}>{folder}</span>
                                    <button
                                        type="button"
                                        className="project-dialog-folder-remove"
                                        aria-label={`Remove ${folder}`}
                                        disabled={!editing}
                                        onClick={() => removeFolder(folder)}
                                    >
                                        <XIcon className="project-dialog-folder-remove-icon" />
                                    </button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <button
                        type="button"
                        className="session-button project-dialog-add-folder"
                        disabled={!editing || bridge === undefined || folders.length >= MAX_PROJECT_FOLDERS}
                        onClick={() => void addFolder()}
                    >
                        <PlusIcon className="project-dialog-add-folder-icon" />
                        Add folder
                    </button>
                </div>
                {problem !== undefined ? (
                    <p className="session-notice session-notice-error" role="alert">{problem}</p>
                ) : null}
            </div>
        </OverlaySheet>
    );
}
