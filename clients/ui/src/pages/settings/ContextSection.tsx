import { useEffect, useState } from "react";

import { chatTabs } from "../../chat/store.ts";
import { ChevronDownIcon } from "../../components/Icons.tsx";
import {
    contextLimitFromValue,
    contextLimitNow,
    contextLimitOptions,
    contextLimitStatus,
    contextLimitValue,
    parseContextLimit,
    type ContextLimitState,
} from "../../models/context-limit.ts";
import type { DesktopBridge, HostModelsResult } from "../../protocol/bridge.ts";
import { useWorkbench } from "../../workbench/context.tsx";
import { SettingRow } from "./SettingRow.tsx";

type ContextScope = "coordinator" | "global";

type LoadState =
    | { readonly status: "loading" }
    | { readonly status: "ready"; readonly limit: ContextLimitState; readonly scope: ContextScope }
    | { readonly status: "failed"; readonly reason: string };

export const CONTEXT_LIMIT_DESCRIPTION = "Caps the context window Vera uses with every model. Auto uses each model's maximum. Default removes your setting.";

export const COORDINATOR_CONTEXT_LIMIT_DESCRIPTION = "Caps the context window this project's coordinator session uses, up to the model's maximum. Auto uses the project default. Default removes the project's setting.";

const UNREADABLE = "The host did not return the context limit.";

function scopeOf(settings: unknown): ContextScope {
    const value = typeof settings === "object" && settings !== null
        ? (settings as Record<string, unknown>).contextScope
        : undefined;
    return value === "coordinator" ? "coordinator" : "global";
}

function stateFrom(result: HostModelsResult): LoadState {
    if (!result.ok) return { status: "failed", reason: result.reason };
    const limit = parseContextLimit(result.settings);
    return limit === undefined
        ? { status: "failed", reason: UNREADABLE }
        : { status: "ready", limit, scope: scopeOf(result.settings) };
}

// Settings replaces the chat in the center pane, so the most recently active chat
// tab is the one whose role decides which context key the row shows and writes.
function activeChatAgentId(layout: ReturnType<typeof useWorkbench>["layout"] | undefined): string | undefined {
    if (layout === undefined) return undefined;
    const tabs = new Map<string, { readonly session?: { readonly agentId: string } }>();
    for (const pane of Object.values(layout.panes)) {
        for (const tab of pane.tabs) tabs.set(tab.id, tab);
    }
    for (const id of layout.recentTabs) {
        // A live chat keeps its session in the tab store; only a restored tab carries it here.
        const agentId = chatTabs.get(id)?.agentId ?? tabs.get(id)?.session?.agentId;
        if (agentId !== undefined) return agentId;
    }
    return undefined;
}

export function ContextLimitControl({ limit, saving, onChange }: {
    readonly limit: ContextLimitState;
    readonly saving: boolean;
    readonly onChange: (tokens: number | null) => void;
}) {
    const options = contextLimitOptions(limit.tokens);
    const value = contextLimitValue(limit.tokens);
    return (
        <div className="context-limit-controls">
            <span className="models-select">
                <select
                    aria-label="Context limit"
                    value={value}
                    disabled={saving}
                    onChange={(event) => {
                        const tokens = contextLimitFromValue(event.currentTarget.value);
                        if (tokens !== undefined) onChange(tokens);
                    }}
                >
                    {options.map((option) => (
                        <option key={option.value} value={option.value} title={option.description}>{option.label}</option>
                    ))}
                </select>
                <ChevronDownIcon className="models-select-chevron" />
            </span>
            <button type="button" className="ghost-btn" data-action="context-limit-default" disabled={saving || limit.source === "default"} onClick={() => onChange(null)}>
                Default
            </button>
        </div>
    );
}

export function ContextSection() {
    const bridge = window.veraDesktop as DesktopBridge | undefined;
    const agentId = activeChatAgentId(useWorkbench().layout);
    const [state, setState] = useState<LoadState>({ status: "loading" });
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState<string | undefined>();

    useEffect(() => {
        if (bridge === undefined) return;
        let live = true;
        bridge.readModelSettings(undefined, agentId).then(
            (result) => {
                if (live) setState(stateFrom(result));
            },
            () => {
                if (live) setState({ status: "failed", reason: UNREADABLE });
            },
        );
        return () => {
            live = false;
        };
    }, [bridge, agentId]);

    const change = (tokens: number | null): void => {
        if (bridge === undefined) return;
        setSaving(true);
        setProblem(undefined);
        bridge.setContextLimit(tokens, undefined, agentId).then(
            (result) => {
                setSaving(false);
                if (!result.ok) {
                    setProblem(result.reason);
                    return;
                }
                const next = stateFrom(result);
                if (next.status === "ready") setState(next);
                else setProblem(UNREADABLE);
            },
            () => {
                setSaving(false);
                setProblem("The host could not change the context limit.");
            },
        );
    };

    const scope = state.status === "ready" ? state.scope : "global";

    return (
        <>
            <h1>Context</h1>
            <p className="settings-lede">How much of a model's context window Vera uses before it compacts the conversation.</p>
            <SettingRow
                id="context.context-limit"
                name={scope === "coordinator" ? "Coordinator context limit" : "Context limit"}
                description={scope === "coordinator" ? COORDINATOR_CONTEXT_LIMIT_DESCRIPTION : CONTEXT_LIMIT_DESCRIPTION}
            >
                {state.status === "ready" ? <ContextLimitControl limit={state.limit} saving={saving} onChange={change} /> : null}
            </SettingRow>
            {state.status === "ready" ? (
                <p className="settings-muted" data-context-limit-status>
                    Now: {contextLimitNow(state.limit, state.scope)}. {contextLimitStatus(state.limit)}
                </p>
            ) : null}
            {bridge === undefined ? (
                <p className="settings-muted">This window is not attached to a host right now.</p>
            ) : state.status === "loading" ? (
                <p className="settings-muted">Reading…</p>
            ) : state.status === "failed" ? (
                <p className="dialog-note" data-tone="danger">Could not read the context limit: {state.reason}</p>
            ) : null}
            {problem === undefined ? null : <p className="dialog-note" data-tone="danger">Could not save the setting: {problem}</p>}
        </>
    );
}
