import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { ChevronDownIcon } from "../../../components/Icons.tsx";
import { usePopoverPlacement } from "../../../components/usePopoverPlacement.ts";

import type { Task } from "../../../../../../packages/arc/src/types.ts";
import { sessionTitle } from "../../../composer/rules.ts";
import { useRouter } from "../../router.tsx";
import { usePaneTab } from "../../../workbench/tab-context.tsx";
import type { SessionRoute } from "../../routes.ts";
import type { DesktopBridge } from "../../../protocol/bridge.ts";
import { offerDraft } from "../../../session/drafts.ts";
import { readNotesOffer } from "../../../state/notesOffer.ts";
import { ArcDraftWarning } from "../ArcDraftWarning.tsx";
import { createArcSourceRequest } from "../arc-source-operations.ts";
import { arcDraftIsDirty, discardArcDraft } from "../draft-guard.ts";
import { taskErrorMessage } from "./task-actions.ts";

export const ARC_TASK_SESSION_DRAFT = "Work on Arc task <full ID>: <title>";

export function taskSessionDraft(id: string, title: string): string {
    const text = ARC_TASK_SESSION_DRAFT.replace("<full ID>", id).replace("<title>", title);
    return /[.!?]$/.test(title) ? text : `${text}.`;
}

interface TaskIdentity {
    readonly id: string;
    readonly title: string;
}

interface PendingStart {
    readonly task: TaskIdentity;
    readonly folder: string;
}

interface CreatedTaskSession {
    readonly task: TaskIdentity;
    readonly agentId: string;
    readonly workspace: string;
}

interface TaskSessionControlProps {
    readonly task: TaskIdentity | null;
    readonly bridge: DesktopBridge;
    readonly navigate: (route: SessionRoute) => void;
}

export function TaskSessionButton({ task }: { readonly task: Task | null }) {
    const bridge = typeof window === "undefined" ? undefined : window.veraDesktop;
    if (!bridge || typeof bridge.arc !== "function" || typeof bridge.createSession !== "function"
        || typeof bridge.chooseFolder !== "function" || typeof bridge.existingFolders !== "function") return null;
    return <DesktopTaskSession task={task} bridge={bridge} />;
}

function DesktopTaskSession({ task, bridge }: { readonly task: Task | null; readonly bridge: DesktopBridge }) {
    const { navigate } = useRouter();
    return <TaskSessionControl task={task} bridge={bridge} navigate={navigate} />;
}

export function TaskSessionControl({ task, bridge, navigate }: TaskSessionControlProps) {
    const paneTab = usePaneTab();
    const [busy, setBusy] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [pending, setPending] = useState<PendingStart | null>(null);
    const [created, setCreated] = useState<CreatedTaskSession | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const active = useRef(false);
    const mounted = useRef(false);
    const menu = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const sessionButton = useRef<HTMLButtonElement>(null);
    const restoreFocus = useRef<"session" | "menu" | null>(null);
    useLayoutEffect(() => {
        if (!busy && restoreFocus.current) {
            const target = restoreFocus.current === "menu" ? trigger.current : sessionButton.current;
            restoreFocus.current = null;
            target?.focus();
        }
    }, [busy]);
    const placed = usePopoverPlacement(menuOpen, menu);
    const request = createArcSourceRequest(bridge);

    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    useEffect(() => {
        if (!menuOpen) return;
        menu.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus();
        const outside = (event: PointerEvent) => {
            if (!menu.current?.contains(event.target as Node)) setMenuOpen(false);
        };
        const escape = (event: KeyboardEvent) => {
            if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setMenuOpen(false);
                trigger.current?.focus();
            }
        };
        document.addEventListener("pointerdown", outside);
        document.addEventListener("keydown", escape);
        return () => {
            document.removeEventListener("pointerdown", outside);
            document.removeEventListener("keydown", escape);
        };
    }, [menuOpen]);

    function finish() {
        active.current = false;
        if (mounted.current) setBusy(false);
    }

    function open(session: CreatedTaskSession) {
        navigate({
            kind: "session",
            agentId: session.agentId,
            title: sessionTitle(taskSessionDraft(session.task.id, session.task.title)),
            workspace: session.workspace,
        });
    }

    async function link(session: CreatedTaskSession) {
        try {
            await request("record_session", { ref: session.task.id, session_id: session.agentId }, { write: true });
            if (mounted.current) open(session);
        } catch (error) {
            if (mounted.current) {
                setCreated(session);
                setProblem(`Session started, but the link could not be confirmed: ${taskErrorMessage(error)}`);
            }
        } finally {
            finish();
        }
    }

    async function create(start: PendingStart) {
        let result: Awaited<ReturnType<DesktopBridge["createSession"]>>;
        try {
            result = await bridge.createSession(start.folder, undefined, readNotesOffer());
        } catch {
            if (mounted.current) setProblem("Vera could not confirm whether the session started. Check Sessions before trying again.");
            finish();
            return;
        }
        if (!result.ok) {
            if (mounted.current) setProblem(`${result.reason} If the response was lost, the session may have started. Check Sessions before trying again.`);
            finish();
            return;
        }
        const session = { task: start.task, agentId: result.agentId, workspace: result.workspace };
        offerDraft(session.agentId, taskSessionDraft(session.task.id, session.task.title));
        await link(session);
    }

    async function start(anotherFolder: boolean) {
        if (active.current || created || !task) return;
        const focused = document.activeElement;
        let moved = false;
        const trackFocus = (event: FocusEvent) => { if (event.target !== focused) moved = true; };
        document.addEventListener("focusin", trackFocus);
        const returnTo = menuOpen ? "menu" : "session";
        active.current = true;
        setBusy(true);
        setMenuOpen(false);
        setProblem(null);
        const selected = { id: task.id, title: task.title };
        try {
            let folder: string | undefined;
            if (!anotherFolder) {
                const recent = await request("get_recent_task_session", { ref: selected.id });
                if (recent?.workspace && (await bridge.existingFolders([recent.workspace])).includes(recent.workspace)) folder = recent.workspace;
            }
            if (!folder) folder = await bridge.chooseFolder();
            if (!mounted.current || !folder) {
                if (mounted.current && !moved && (document.activeElement === document.body || document.activeElement === focused)) restoreFocus.current = returnTo;
                finish();
                return;
            }
            const next = { task: selected, folder };
            if (paneTab === undefined && arcDraftIsDirty()) {
                setPending(next);
                return;
            }
            await create(next);
        } catch (error) {
            if (mounted.current) {
                setProblem(taskErrorMessage(error));
                if (!moved && (document.activeElement === document.body || document.activeElement === focused)) restoreFocus.current = returnTo;
            }
            finish();
        } finally {
            document.removeEventListener("focusin", trackFocus);
        }
    }

    function retryLink() {
        if (active.current || !created) return;
        active.current = true;
        setBusy(true);
        setProblem(null);
        void link(created);
    }

    return <div className="arc-task-session">
        <div className="arc-task-split">
            <button ref={sessionButton} type="button" className="ghost-btn" disabled={!task || busy || !!created} onClick={() => void start(false)}>Session</button>
            <div className="arc-task-menu" ref={menu} onBlur={(event) => {
                if (menuOpen && (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget))) setMenuOpen(false);
            }}>
                <button ref={trigger} type="button" className="ghost-btn" aria-label="Session menu" aria-haspopup="menu" aria-expanded={menuOpen}
                    disabled={!task || busy || !!created} onClick={() => setMenuOpen(!menuOpen)}><ChevronDownIcon /></button>
                {menuOpen ? <div className="folder-menu folder-menu-narrow" role="menu" data-popover="below-end" style={placed} onKeyDown={(event) => {
                    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
                    const index = items.indexOf(document.activeElement as HTMLButtonElement);
                    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
                        : (index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length;
                    items[next]?.focus();
                }}>
                    <button type="button" role="menuitem" className="folder-item" onClick={() => void start(false)}>This Mac</button>
                    <button type="button" role="menuitem" className="folder-item" onClick={() => void start(true)}>Another folder</button>
                </div> : null}
            </div>
        </div>
        {problem ? <div className="arc-task-session-error" role="alert">
            <span>{problem}</span>
            {created ? <span>
                <button type="button" className="ghost-btn" disabled={busy} onClick={() => void retryLink()}>Retry link</button>
                <button type="button" className="ghost-btn" disabled={busy} onClick={() => open(created)}>Open session</button>
            </span> : null}
        </div> : null}
        {pending ? <ArcDraftWarning title="Leave task?" onCancel={() => { setPending(null); finish(); }} onDiscard={() => {
            if (!discardArcDraft()) return;
            setPending(null);
            void create(pending);
        }} /> : null}
    </div>;
}
