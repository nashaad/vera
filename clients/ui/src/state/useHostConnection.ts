import { useCallback, useEffect, useReducer, useRef } from "react";

import type { DesktopEvent } from "../protocol/bridge.ts";
import { sessionPageOptions } from "../protocol/sessions.ts";
import { parseSessionCache, sessionCachePath } from "../protocol/sessionCache.ts";
import { HostProtocolClient, type AgentListFacts, type ListAgentsOptions, type WorkRowFacts } from "../protocol/client.ts";
import type { BackgroundTaskRequest, BackgroundTaskResponse } from "../protocol/backgroundTaskFacts.ts";
import { INITIAL_STATE, reduceConnection, type UiState } from "./connection.ts";
import { HOST_POLL_MS } from "./frameBudget.ts";
import { SessionPager } from "./sessionPager.ts";
import { describeEvent, type OutputLog } from "./outputLog.ts";
import { PlannedRestartWatch, replacedBuild, type RestartStep } from "./plannedRestart.ts";

export interface HostConnection {
    readonly state: UiState;
    reconnect(): void;
    answer(id: string, yes: boolean): void;
    // Reads the session list now rather than at the next poll.
    refreshSessions(): void;
    refreshApprovalDefault(): void;
    /** `onNoPage` runs when no host is attached or the request ends without a page. */
    showMoreSessions(onNoPage?: () => void): void;
    listAgents(options?: ListAgentsOptions): Promise<AgentListFacts>;
    getWorkRows(ids: readonly string[], signal?: AbortSignal): Promise<{ readonly sessions: Readonly<Record<string, WorkRowFacts>> }>;
    backgroundCommands(request: BackgroundTaskRequest): Promise<BackgroundTaskResponse>;
}

export function useHostConnection(log: OutputLog): HostConnection {
    const [state, dispatch] = useReducer(reduceConnection, INITIAL_STATE);
    const clientRef = useRef<HostProtocolClient | undefined>(undefined);
    // Bumped whenever the connection changes, so a late reply never lands on a newer one.
    const generationRef = useRef(0);
    const restartRef = useRef(new PlannedRestartWatch());
    const readyBuildRef = useRef<string | null>(null);
    const readyHomeRef = useRef<string | undefined>(undefined);
    const pagerRef = useRef(new SessionPager());
    const restoreTailLengthRef = useRef(0);
    const sessionRequestRef = useRef(0);

    const dropClient = (reason: string): void => {
        generationRef.current += 1;
        sessionRequestRef.current += 1;
        pagerRef.current.invalidate();
        clientRef.current?.failAll(reason);
        clientRef.current = undefined;
    };

    const reconnect = (message: string): void => {
        dropClient("Reconnecting.");
        log.append("info", message);
        window.veraDesktop.reconnect();
    };

    const followRestart = (step: RestartStep): void => {
        if (step.kind === "announced") {
            log.append("info", `The host is restarting as build ${step.buildId}.`);
            dispatch({ type: "restarting", buildId: step.buildId });
        } else if (step.kind === "reconnect") {
            reconnect("The host restarted. Reconnecting.");
        }
    };

    const refresh = (client: HostProtocolClient, generation: number, poll = false, restoreTailLength = 0): void => {
        const current = (): boolean => generationRef.current === generation;
        client.hostIdentity().then((identity) => {
            if (!current()) return;
            if (replacedBuild(readyBuildRef.current, identity) !== undefined) {
                reconnect("The host restarted. Reconnecting.");
                return;
            }
            dispatch({ type: "identity", identity });
        }).catch(() => {
            if (current()) dispatch({ type: "identity-failed" });
        });
        const options = sessionPageOptions();
        if (restoreTailLength > 0) {
            void pagerRef.current.restoreTail(
                () => client.listAgents(options),
                (cursor) => client.listAgents(sessionPageOptions(cursor)),
                restoreTailLength,
                (update) => {
                    if (current()) dispatch({ type: "sessions", ...update });
                },
            ).catch((error: unknown) => {
                if (current()) {
                    log.append("warning", `Session tail restore failed: ${messageOf(error)}`);
                    dispatch({ type: "notice", message: messageOf(error) });
                }
            }).finally(() => {
                if (current()) restoreTailLengthRef.current = 0;
            });
            return;
        }
        const listing = poll ? client.pollAgents(options) : client.listAgents(options);
        if (listing === undefined) return;
        const request = ++sessionRequestRef.current;
        listing.then((list) => {
            if (current() && request === sessionRequestRef.current) {
                dispatch({ type: "sessions", ...pagerRef.current.applyFirstPage(list) });
            }
        }).catch((error: unknown) => {
            if (!current() || request !== sessionRequestRef.current) return;
            log.append("warning", `Session list failed: ${messageOf(error)}`);
            dispatch({ type: "notice", message: messageOf(error) });
        });
    };

    // Reads only refs and the stable dispatch and log, so one function serves every render.
    const refreshSessions = useCallback((): void => {
        const client = clientRef.current;
        if (client !== undefined) refresh(client, generationRef.current);
    }, []);

    const refreshApprovalDefault = useCallback((): void => {
        const client = clientRef.current;
        if (client === undefined) return;
        const generation = generationRef.current;
        void client.hostIdentity().catch(() => undefined).then(() => {
            if (generation === generationRef.current && clientRef.current === client) refresh(client, generation);
        });
    }, []);

    const showMoreSessions = useCallback((onNoPage?: () => void): void => {
        const client = clientRef.current;
        if (client === undefined) onNoPage?.();
        // A request already in flight answers for this one.
        if (client === undefined || pagerRef.current.isBusy) return;
        const generation = generationRef.current;
        void pagerRef.current.loadMore((cursor) => client.listAgents(sessionPageOptions(cursor))).then((update) => {
            if (generationRef.current === generation && update !== undefined) {
                dispatch({ type: "sessions", ...update });
            } else {
                onNoPage?.();
            }
        }).catch((error: unknown) => {
            onNoPage?.();
            if (generationRef.current === generation) {
                log.append("warning", `Session page failed: ${messageOf(error)}`);
                dispatch({ type: "notice", message: messageOf(error) });
            }
        });
    }, [log]);

    const getWorkRows = useCallback((ids: readonly string[], signal?: AbortSignal) => {
        const client = clientRef.current;
        if (client === undefined) return Promise.reject(new Error("The host is not connected."));
        return client.getWorkRows(ids, signal);
    }, []);

    const backgroundCommands = useCallback((request: BackgroundTaskRequest) => {
        const client = clientRef.current;
        if (client === undefined) return Promise.reject(new Error("The host is not connected."));
        return client.backgroundCommands(request);
    }, []);

    useEffect(() => {
        const bridge = window.veraDesktop;
        if (bridge === undefined) {
            dispatch({
                type: "event",
                event: { type: "failed", message: "This page runs only inside the desktop app." },
            });
            return;
        }
        const onEvent = (event: DesktopEvent): void => {
            const line = describeEvent(event);
            if (line !== undefined) log.append(line.kind, line.text);
            if (event.type === "command") return;
            if (event.type === "frame") {
                clientRef.current?.feed(event.text);
                return;
            }
            const step = restartRef.current.observe(event);
            if (step.kind !== "none") {
                followRestart(step);
                return;
            }
            if (event.type === "ready") {
                restartRef.current.clear();
                if (readyHomeRef.current !== undefined && readyHomeRef.current !== event.home) {
                    pagerRef.current.reset();
                    restoreTailLengthRef.current = 0;
                }
                readyHomeRef.current = event.home;
                readyBuildRef.current = event.buildId;
                dropClient("Reconnecting.");
                const client = new HostProtocolClient((text) => window.veraDesktop.send(text));
                clientRef.current = client;
                dispatch({ type: "event", event });
                const generation = generationRef.current;
                const restoreTailLength = Math.max(pagerRef.current.tailLength, restoreTailLengthRef.current);
                if (restoreTailLength > 0) {
                    restoreTailLengthRef.current = restoreTailLength;
                }
                void bridge.readFilePreview(sessionCachePath(event.home), event.home).then((file) => {
                    if (generationRef.current !== generation || !file.ok || file.cut) return;
                    try {
                        const rows = parseSessionCache(JSON.parse(file.text));
                        if (rows !== undefined) dispatch({ type: "cached-sessions", home: event.home, rows });
                    } catch {}
                }).catch(() => {});
                refresh(client, generation, false, restoreTailLength);
                return;
            }
            if (event.type === "missing_cli" || event.type === "failed" || event.type === "build_changed") {
                restartRef.current.clear();
                dropClient("Vera did not start.");
            } else if (event.type === "disconnected") {
                dropClient(event.reason);
            }
            dispatch({ type: "event", event });
        };
        const unsubscribe = bridge.onEvent(onEvent);
        bridge.start();
        return () => {
            unsubscribe();
            dropClient("The window closed.");
        };
    }, []);

    useEffect(() => {
        if (state.phase !== "attached") return;
        const timer = setInterval(() => {
            const client = clientRef.current;
            if (client !== undefined) refresh(client, generationRef.current, true);
        }, HOST_POLL_MS);
        return () => clearInterval(timer);
    }, [state.phase]);

    const listAgents = useCallback((options?: ListAgentsOptions) => {
        const client = clientRef.current;
        if (client === undefined) return Promise.reject(new Error("The host is not connected."));
        return client.listAgents(options);
    }, []);

    return {
        state,
        listAgents,
        refreshSessions,
        refreshApprovalDefault,
        showMoreSessions,
        getWorkRows,
        backgroundCommands,
        reconnect: () => {
            restartRef.current.clear();
            reconnect("Reconnect requested.");
        },
        answer: (id, yes) => {
            window.veraDesktop.answer(id, yes);
            log.append("info", `Answered ${yes ? "yes" : "no"}.`);
            dispatch({ type: "answered" });
        },
    };
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
