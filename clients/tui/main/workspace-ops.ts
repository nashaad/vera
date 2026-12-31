import type { SessionSearchQuery } from "../../../src/store/session-search.ts";
import { tuiComposerOverlayInset } from "../appearance.ts";
import { startTuiCommandPalette } from "../command-palette.ts";
import { startTuiHelp } from "../help.ts";
import { isWorkerFreeClient } from "../jsonl-view-client.ts";
import { subagentTitle } from "../subagent-title.ts";
import { sessionLabel } from "../session-label.ts";
import { buildJumpRows, openJumpMenu as openJumpMenuState, type JumpOrigin } from "../jump.ts";
import { beginCreateSession, beginSessionResume } from "../main.ts";
import { focusedAgentClient, focusedAgentState } from "../main/agents-dials.ts";
import { clearSearchLanding, coreHelpCommands, registeredPaletteEntries, setComposerMargin } from "../main/chrome.ts";
import { focusActiveSurface } from "../main/focus-switch.ts";
import { renderJumpMenu } from "../main/palette-jump.ts";
import { anyOverlayOpen, renderState } from "../main/render-state.ts";
import { captureTranscriptScrollAnchor, transcriptFollowsBottom } from "../main/transcript-nodes.ts";
import { startTuiNamePrompt, type TuiNamePromptTarget } from "../name-prompt.ts";
import { applySearchFailure, applySearchResults, startSearchOverlay, type SearchScope } from "../search-overlay.ts";
import { startTuiSessionPicker, type TuiSettingsPickerState } from "../settings-picker.ts";
import { appendTuiError, appendTuiNotice } from "../state.ts";
import { startWorkTab, type WorkTabState } from "../work-tab.ts";
import { applyWorkspaceWorkIndex, clampWorkspaceRailColumns, openWorkspaceSelection, refreshWorkspaceSidebarSessions, startWorkspaceSidebar, workspaceCycleTarget, workspaceRailColumns, workspaceSidebarSessions, type WorkspaceSidebarAction, type WorkspaceSidebarState } from "../workspace-sidebar.ts";
import type { TuiRuntime } from "./runtime.ts";
import { cancelExtensionReveal } from "./extension-reveal.ts";
import { listAgentPageForTui } from "./session-listing-page.ts";

export function openJumpMenuOverlay(rt: TuiRuntime): void {
    if (rt.jumpMenu !== undefined || anyOverlayOpen(rt)) return;
    if (rt.dependencies.listAgents === undefined) {
        rt.state = appendTuiNotice(
            rt.state,
            "Jumping between conversations is unavailable on this host",
        );
        renderState(rt);
        return;
    }
    void rt.dependencies.listAgents().then((agents) => {
        if (rt.shuttingDown || anyOverlayOpen(rt)) return;
        const currentId = rt.client.agentId;
        const originAgent = agents.find((agent) =>
            agent.id === rt.backOriginId
        );
        const back: JumpOrigin | undefined = originAgent === undefined
            ? undefined
            : {
                sessionId: originAgent.id,
                sessionPath: originAgent.session_path,
                title: subagentTitle(
                    sessionLabel({ title: originAgent.title, handle: originAgent.name, id: originAgent.id }),
                    originAgent.parent_id,
                ),
            };
        const needsYou = (rt.workIndex?.rows ?? []).filter((row) =>
            row.section === "needs_you"
        );
        rt.jumpMenu = openJumpMenuState(buildJumpRows({
            currentId,
            back,
            needsYou,
            agents,
        }));
        if (rt.jumpMenu === undefined) {
            rt.state = appendTuiNotice(
                rt.state,
                "Nowhere to jump: nothing needs you and this conversation"
                    + " has no parent or children",
            );
            renderState(rt);
            return;
        }
        renderJumpMenu(rt);
    }).catch((error) => {
        if (rt.shuttingDown) return;
        rt.state = appendTuiError(
            rt.state,
            `Could not build the jump menu: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
        renderState(rt);
    });
}

export function openWorkTab(rt: TuiRuntime): void {
    if (rt.workIndex === undefined) {
        rt.state = appendTuiError(
            rt.state,
            "This host does not report work; reconnect to see the inbox",
        );
        renderState(rt);
        rt.composer.focus();
        return;
    }
    rt.workTab = startWorkTab(rt.workIndex);
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export function toggleWorkspaceSidebar(rt: TuiRuntime): void {
    if (rt.workspaceSidebar === undefined) openWorkspaceSidebar(rt);
    else closeWorkspaceSidebar(rt);
}

// The rail only displays: it never takes focus, and `/resume` stays the one place to act on a session.
export function openWorkspaceSidebar(rt: TuiRuntime): void {
    if (rt.dependencies.listAgents === undefined) {
        rt.state = appendTuiError(
            rt.state,
            "This host does not list sessions; reconnect to switch",
        );
        renderState(rt);
        rt.composer.focus();
        return;
    }
    const generation = rt.clientGeneration;
    void listAgentPageForTui(rt).then((page) => {
        if (rt.shuttingDown || generation !== rt.clientGeneration) return;
        const sessions = workspaceSidebarSessions(page.agents);
        const opened = startWorkspaceSidebar(
            sessions,
            rt.workspacePinnedIds,
            rt.client.agentId,
            page.connectedClients,
        );
        rt.workspaceSidebar = rt.workIndex === undefined
            ? opened
            : applyWorkspaceWorkIndex(opened, rt.workIndex);
        renderState(rt);
    }).catch((error) => {
        if (rt.shuttingDown) return;
        rt.state = appendTuiError(
            rt.state,
            `Could not list sessions: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
        renderState(rt);
    });
}

export function cycleLiveSession(rt: TuiRuntime, direction: 1 | -1): void {
    const openFrom = (listed: WorkspaceSidebarState): void => {
        const target = workspaceCycleTarget(
            listed,
            direction,
            new Date(),
            rt.renderer.width,
        );
        if (target === undefined) return;
        const action = openWorkspaceSelection(listed, target.id);
        if (action !== undefined) {
            runWorkspaceSidebarAction(rt, action, false);
        }
    };
    if (rt.workspaceSidebar !== undefined) {
        openFrom(rt.workspaceSidebar);
        return;
    }
    if (rt.dependencies.listAgents === undefined) {
        rt.state = appendTuiError(
            rt.state,
            "This host does not list sessions; reconnect to switch",
        );
        renderState(rt);
        return;
    }
    const generation = rt.clientGeneration;
    void listAgentPageForTui(rt).then((page) => {
        if (rt.shuttingDown || generation !== rt.clientGeneration) return;
        const sessions = workspaceSidebarSessions(page.agents);
        const opened = startWorkspaceSidebar(
            sessions,
            rt.workspacePinnedIds,
            rt.client.agentId,
            page.connectedClients,
        );
        openFrom(
            rt.workIndex === undefined
                ? opened
                : applyWorkspaceWorkIndex(opened, rt.workIndex),
        );
    }).catch((error) => {
        if (rt.shuttingDown) return;
        rt.state = appendTuiError(
            rt.state,
            `Could not list sessions: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
        renderState(rt);
    });
}

// One list read at a time per client. Changes that arrive meanwhile share one more.
const rosterReads = new WeakMap<TuiRuntime, { again: boolean }>();

export function refreshWorkspaceSidebarRoster(rt: TuiRuntime): void {
    if (rt.dependencies.listAgents === undefined) return;
    const running = rosterReads.get(rt);
    if (running !== undefined) {
        running.again = true;
        return;
    }
    const read = { again: false };
    rosterReads.set(rt, read);
    void readWorkspaceSidebarRoster(rt).finally(() => {
        rosterReads.delete(rt);
        if (read.again && !rt.shuttingDown) refreshWorkspaceSidebarRoster(rt);
    });
}

async function readWorkspaceSidebarRoster(rt: TuiRuntime): Promise<void> {
    const generation = rt.clientGeneration;
    try {
        const page = await listAgentPageForTui(rt);
        if (rt.shuttingDown || generation !== rt.clientGeneration) return;
        const open = rt.workspaceSidebar;
        if (open === undefined) return;
        const listed = refreshWorkspaceSidebarSessions(
            open,
            workspaceSidebarSessions(page.agents),
            page.connectedClients,
        );
        rt.workspaceSidebar = rt.workIndex === undefined
            ? listed
            : applyWorkspaceWorkIndex(listed, rt.workIndex);
        renderState(rt);
    } catch {
        // The sidebar keeps the rows it has until the next change.
    }
}

export function applyWorkspaceRail(rt: TuiRuntime): void {
    const columns = rt.workspaceSidebar === undefined
        ? undefined
        : workspaceRailColumns(rt.renderer.width, rt.workspaceRailPreferred);
    if (columns !== rt.workspaceRail) {
        rt.workspaceRail = columns;
        if (transcriptFollowsBottom(rt)) {
            rt.pendingTranscriptScrollRestore = { scrollTop: 0, atBottom: true };
        } else {
            captureTranscriptScrollAnchor(rt);
        }
        rt.workspaceSidebarView.setRail(columns);
    }
    const occupied = rt.workspaceSidebarView.railColumns() ?? 0;
    if (
        occupied === rt.workspaceRailLaidOut
        && rt.renderer.width === rt.workspaceRailLaidOutColumns
    ) return;
    rt.workspaceRailLaidOut = occupied;
    rt.workspaceRailLaidOutColumns = rt.renderer.width;
    rt.app.paddingLeft = occupied;
    rt.workspaceSidebarView.surface.left = 0;
    rt.overlayScrim.left = 0;
    rt.overlayScrim.width = rt.renderer.width;
    rt.statusBand.left = occupied;
    if (
        rt.resumeOverlay.setColumns(Math.max(1, rt.renderer.width - occupied))
    ) {
        setComposerMargin(rt, rt.composerMarginRows);
    }
    rt.commandSuggestionsBox.left = occupied;
    rt.jumpMenuBox.left = occupied
        + tuiComposerOverlayInset(rt.appearance).paddingLeft;
    // The transcript bullet hangs at column 0; keep it off the rail's divider.
    rt.sidebar.body.paddingLeft = occupied > 0 ? 1 : 0;
    rt.sidebar.refit();
}

export function resizeWorkspaceRailAt(rt: TuiRuntime, pointerColumn: number): void {
    if (rt.workspaceRail === undefined) return;
    const occupied = rt.workspaceSidebarView.railColumns();
    if (occupied === undefined) return;
    const inset = occupied - rt.workspaceRail;
    const next = clampWorkspaceRailColumns(
        pointerColumn + 1 - inset,
        rt.renderer.width,
    );
    if (next === undefined || next === rt.workspaceRail) return;
    rt.workspaceRailPreferred = next;
    renderState(rt);
}

export function closeWorkspaceSidebar(rt: TuiRuntime): void {
    rt.workspaceSidebar = undefined;
    rt.workspaceRailDragging = false;
    rt.workspaceSidebarView.box.borderColor = rt.theme.element;
    rt.workspaceSidebarView.surface.visible = false;
    renderState(rt);
}

export function runWorkspaceSidebarAction(rt: TuiRuntime, 
    action: WorkspaceSidebarAction,
    armsBack = true,
): void {
    // The rail is working-set chrome. Opening another row must not stop live work on the session you left; `/resume` Enter still does.
    beginSessionResume(rt, 
        action.session_path,
        action.session_id,
        false,
        armsBack,
        "keep_running",
        action.active ? "attach" : "jsonl",
    );
}

export function openResumePicker(rt: TuiRuntime): void {
    if (rt.dependencies.listAgents === undefined) {
        rt.state = appendTuiError(rt.state, "Session listing is unavailable");
        renderState(rt);
        return;
    }
    const version = ++rt.resumeListVersion;
    const targetAgentId = focusedAgentClient(rt).agentId;
    const nothingToLeave = (hasUserContent?: boolean): boolean => {
        const state = focusedAgentState(rt);
        return isWorkerFreeClient(rt.client) || (
            hasUserContent !== true
            && state.transcriptStarted === false
            && !state.working
            && state.compactingSince === undefined
            && state.queuedPrompts.length === 0
            && !rt.promptSubmitting
            && rt.pendingUiRequest === undefined
            && rt.hostedSidebar.pane === undefined
        );
    };
    rt.settingsPicker = startTuiSessionPicker(
        [],
        targetAgentId,
        true,
        new Date(),
        false,
        [],
        "stop",
        nothingToLeave(),
    );
    focusActiveSurface(rt);
    renderState(rt);
    void listAgentPageForTui(rt).then((page) => {
        if (
            rt.shuttingDown
            || version !== rt.resumeListVersion
            || rt.settingsPicker?.kind !== "session"
        ) {
            return;
        }
        rt.settingsPicker = startTuiSessionPicker(
            page.agents,
            targetAgentId,
            false,
            new Date(),
            false,
            rt.hostedPanePersistence.groups,
            "stop",
            nothingToLeave(page.agents.find((agent) => agent.id === targetAgentId)?.has_user_content),
            page.connectedClients,
        );
        focusActiveSurface(rt);
        renderState(rt);
    }).catch((error) => {
        if (
            !rt.shuttingDown
            && version === rt.resumeListVersion
            && rt.settingsPicker?.kind === "session"
        ) {
            const message = error instanceof Error
                ? error.message
                : String(error);
            rt.state = appendTuiError(
                rt.state,
                `Could not list sessions: ${message}`,
            );
            rt.settingsPicker = undefined;
            focusActiveSurface(rt);
            renderState(rt);
        }
    });
}

export function closeWorkSurfaces(rt: TuiRuntime): void {
    rt.workTab = undefined;
    rt.searchOverlay = undefined;
    rt.queuedSearch = undefined;
    rt.workTabView.surface.visible = false;
    rt.searchOverlayView.surface.visible = false;
    rt.composer.focus();
    renderState(rt);
    focusActiveSurface(rt);
}

export function runWorkTabAction(rt: TuiRuntime, 
    open: WorkTabState,
    action:
        | { readonly kind: "close" }
        | {
            readonly kind:
                | "answer_request"
                | "open_session"
                | "open_result";
            readonly session_id: string;
        },
): void {
    if (action.kind === "close") {
        closeWorkSurfaces(rt);
        return;
    }
    const row = open.index.rows.find(
        (candidate) => candidate.session_id === action.session_id,
    );
    closeWorkSurfaces(rt);
    if (row !== undefined) {
        beginSessionResume(rt, row.session_path, row.session_id);
    }
}

export function runSearchOverlayAction(rt: TuiRuntime, 
    action:
        | { readonly kind: "close" }
        | {
            readonly kind: "search";
            readonly query: SessionSearchQuery;
        }
        | {
            readonly kind: "open";
            readonly session_id: string;
            readonly session_path: string;
            readonly entry_id: string | null;
        },
): void {
    if (action.kind === "close") {
        closeWorkSurfaces(rt);
        return;
    }
    if (action.kind === "open") {
        closeWorkSurfaces(rt);
        cancelExtensionReveal(rt);
        rt.pendingSearchTarget = action.entry_id === null
            ? undefined
            : { sessionId: action.session_id, entryId: action.entry_id };
        beginSessionResume(rt, action.session_path, action.session_id);
        return;
    }
    renderState(rt);
    focusActiveSurface(rt);
    if (rt.dependencies.searchSessions === undefined) {
        rt.searchOverlay = rt.searchOverlay === undefined
            ? undefined
            : applySearchFailure(
                rt.searchOverlay,
                action.query,
                "Searching past work is unavailable on this host",
            );
        renderState(rt);
        return;
    }
    beginSearch(rt, action.query);
}

export function beginSearch(rt: TuiRuntime, query: SessionSearchQuery): void {
    if (rt.searchInFlight) {
        rt.queuedSearch = query;
        return;
    }
    rt.searchInFlight = true;
    const finish = (): void => {
        rt.searchInFlight = false;
        const next = rt.queuedSearch;
        rt.queuedSearch = undefined;
        if (next !== undefined && !rt.shuttingDown
            && rt.searchOverlay !== undefined) {
            beginSearch(rt, next);
        }
    };
    void rt.dependencies.searchSessions!(query).then((results) => {
        if (!rt.shuttingDown && rt.searchOverlay !== undefined) {
            rt.searchOverlay = applySearchResults(
                rt.searchOverlay,
                query,
                results,
            );
            renderState(rt);
        }
    }, (error) => {
        if (!rt.shuttingDown && rt.searchOverlay !== undefined) {
            rt.searchOverlay = applySearchFailure(
                rt.searchOverlay,
                query,
                error instanceof Error ? error.message : String(error),
            );
            renderState(rt);
        }
    }).finally(finish);
}

export function openNamePrompt(rt: TuiRuntime, 
    target: TuiNamePromptTarget,
    label: string,
    parent: TuiSettingsPickerState | undefined,
    value?: string,
): void {
    rt.namePrompt = startTuiNamePrompt(target, label, parent, value);
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export function openSearchOverlay(rt: TuiRuntime, scope?: SearchScope): void {
    clearSearchLanding(rt);
    const target = focusedAgentClient(rt);
    rt.searchOverlay = startSearchOverlay(target.workspace ?? process.cwd(), {
        ...(target.agentId === undefined
            ? {}
            : { sessionId: target.agentId }),
        ...(scope === undefined ? {} : { scope }),
    });
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export function openCommandPalette(rt: TuiRuntime): void {
    rt.commandPalette = startTuiCommandPalette(registeredPaletteEntries(rt));
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}

export function openHelp(rt: TuiRuntime, tab: "general" | "keys" = "general"): void {
    const nextHelp = startTuiHelp(coreHelpCommands(rt), rt.hostExtensionCommands);
    rt.help = tab === "general" ? nextHelp : { ...nextHelp, tab, open: true };
    rt.composer.blur();
    renderState(rt);
    focusActiveSurface(rt);
}
