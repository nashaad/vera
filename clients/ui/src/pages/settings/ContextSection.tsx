import { useEffect, useState } from "react";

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
import { SettingRow } from "./SettingRow.tsx";

type LoadState =
    | { readonly status: "loading" }
    | { readonly status: "ready"; readonly limit: ContextLimitState }
    | { readonly status: "failed"; readonly reason: string };

export const CONTEXT_LIMIT_DESCRIPTION = "Caps the context window Vera uses with every model. Auto uses each model's maximum. Default removes your setting.";

const UNREADABLE = "The host did not return the context limit.";

function stateFrom(result: HostModelsResult): LoadState {
    if (!result.ok) return { status: "failed", reason: result.reason };
    const limit = parseContextLimit(result.settings);
    return limit === undefined ? { status: "failed", reason: UNREADABLE } : { status: "ready", limit };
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
    const [state, setState] = useState<LoadState>({ status: "loading" });
    const [saving, setSaving] = useState(false);
    const [problem, setProblem] = useState<string | undefined>();

    useEffect(() => {
        if (bridge === undefined) return;
        let live = true;
        bridge.readModelSettings().then(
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
    }, [bridge]);

    const change = (tokens: number | null): void => {
        if (bridge === undefined) return;
        setSaving(true);
        setProblem(undefined);
        bridge.setContextLimit(tokens).then(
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

    return (
        <>
            <h1>Context</h1>
            <p className="settings-lede">How much of a model's context window Vera uses before it compacts the conversation.</p>
            <SettingRow id="context.context-limit" name="Context limit" description={CONTEXT_LIMIT_DESCRIPTION}>
                {state.status === "ready" ? <ContextLimitControl limit={state.limit} saving={saving} onChange={change} /> : null}
            </SettingRow>
            {state.status === "ready" ? (
                <p className="settings-muted" data-context-limit-status>
                    Now: {contextLimitNow(state.limit)}. {contextLimitStatus(state.limit)}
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
