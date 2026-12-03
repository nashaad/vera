import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { MAX_HISTORY_BLOCKS, type Block, type SessionWatch } from "../session/model.ts";
import type { SentPrompt } from "./requests.ts";

interface HistoryPrompt {
    readonly id: symbol;
    readonly text: string;
    readonly requestId?: string;
    readonly pending?: boolean;
}

export interface PromptHistory {
    readonly agentId: string;
    readonly loaded: boolean;
    readonly history: readonly Block[];
    readonly live: readonly Block[];
    readonly entries: readonly HistoryPrompt[];
}

function userTexts(blocks: readonly Block[]): string[] {
    return blocks.flatMap((block) => block.kind === "user" && block.text.length > 0 ? [block.text] : []);
}

export function initialPromptHistory(watch: SessionWatch): PromptHistory {
    return {
        agentId: watch.agentId,
        loaded: watch.loaded,
        history: watch.history,
        live: watch.live,
        entries: userTexts([...watch.history, ...watch.live]).slice(-MAX_HISTORY_BLOCKS).map((text) => ({ id: Symbol(), text })),
    };
}

// A checkpoint changes block identities. Match the previous tail in the new page in linear time.
function afterPrevious(before: readonly string[], after: readonly string[]): readonly string[] {
    if (before.length === 0) return after;
    const pattern = [...before].reverse();
    const prefix = new Array<number>(pattern.length).fill(0);
    for (let index = 1, matched = 0; index < pattern.length; index += 1) {
        while (matched > 0 && pattern[index] !== pattern[matched]) matched = prefix[matched - 1]!;
        if (pattern[index] === pattern[matched]) matched += 1;
        prefix[index] = matched;
    }
    let matched = 0;
    let best = 0;
    let end = 0;
    for (let index = 0; index < after.length; index += 1) {
        const text = after[after.length - index - 1];
        while (matched > 0 && text !== pattern[matched]) matched = prefix[matched - 1]!;
        if (text === pattern[matched]) matched += 1;
        const candidateEnd = after.length - index + matched - 1;
        if (matched > best || (matched === best && matched > 0 && candidateEnd < end)) {
            best = matched;
            end = candidateEnd;
        }
        if (matched === pattern.length) matched = prefix[matched - 1]!;
    }
    return best === 0 ? after : after.slice(end);
}

function appendObserved(entries: readonly HistoryPrompt[], texts: readonly string[]): readonly HistoryPrompt[] {
    if (texts.length === 0) return entries;
    const next = [...entries];
    for (const text of texts) {
        const index = next.findIndex((entry) => entry.pending === true && entry.text === text);
        if (index === -1) next.push({ id: Symbol(), text });
        else next[index] = { ...next[index]!, pending: false };
    }
    return next.slice(-MAX_HISTORY_BLOCKS);
}

export function syncPromptHistory(state: PromptHistory, watch: SessionWatch): PromptHistory {
    if (state.agentId !== watch.agentId) return initialPromptHistory(watch);
    if (!watch.loaded) return state;
    if (!state.loaded) {
        const loaded = initialPromptHistory(watch);
        const entries = [...loaded.entries];
        for (const pending of state.entries.filter((entry) => entry.pending === true)) {
            const index = entries.findLastIndex((entry) => entry.requestId === undefined && entry.text === pending.text);
            if (index === -1) entries.push(pending);
            else entries[index] = { ...pending, pending: false };
        }
        return { ...loaded, entries: entries.slice(-MAX_HISTORY_BLOCKS) };
    }
    const historyChanged = state.history !== watch.history;
    if (!historyChanged && state.live.length === watch.live.length) return state;

    let entries = state.entries;
    const shared = historyChanged ? new Set(watch.history) : undefined;
    const anchor = shared === undefined ? undefined : state.history.find((block) => shared.has(block));
    if (anchor !== undefined) {
        const prefix = userTexts(watch.history.slice(0, watch.history.indexOf(anchor)));
        if (prefix.length > 0) entries = [...prefix.map((text) => ({ id: Symbol(), text })), ...entries].slice(-MAX_HISTORY_BLOCKS);
        const lastShared = state.history.findLast((block) => shared!.has(block))!;
        entries = appendObserved(entries, userTexts(watch.history.slice(watch.history.indexOf(lastShared) + 1)));
        if (watch.live.length >= state.live.length) {
            entries = appendObserved(entries, userTexts(watch.live.slice(state.live.length)));
        } else {
            entries = appendObserved(entries, afterPrevious(userTexts(state.live), userTexts(watch.live)));
        }
    } else if (!historyChanged && watch.live.length >= state.live.length) {
        entries = appendObserved(entries, userTexts(watch.live.slice(state.live.length)));
    } else {
        const before = userTexts([...state.history, ...state.live]);
        const after = userTexts([...watch.history, ...watch.live]);
        entries = appendObserved(entries, afterPrevious(before, after));
    }
    return { agentId: watch.agentId, loaded: true, history: watch.history, live: watch.live, entries };
}

export function rememberPrompt(state: PromptHistory, sent: SentPrompt): PromptHistory {
    if (sent.text.length === 0) return state;
    return {
        ...state,
        entries: [...state.entries, { ...sent, id: Symbol(), pending: true }].slice(-MAX_HISTORY_BLOCKS),
    };
}

export function forgetPrompt(state: PromptHistory, requestId: string): PromptHistory {
    const index = state.entries.findIndex((entry) => entry.requestId === requestId);
    if (index === -1) return state;
    const entry = state.entries[index]!;
    if (entry.pending !== true) {
        const entries = [...state.entries];
        entries[index] = { id: entry.id, text: entry.text };
        return { ...state, entries };
    }
    return { ...state, entries: state.entries.filter((_, position) => position !== index) };
}

export function forgetWithdrawnPrompt(state: PromptHistory, text: string): PromptHistory {
    const index = state.entries.findLastIndex((entry) => entry.pending === true && entry.text === text);
    if (index === -1) return state;
    return { ...state, entries: state.entries.filter((_, position) => position !== index) };
}

export function usePromptHistory(watch: SessionWatch) {
    const [state, setState] = useState(() => initialPromptHistory(watch));
    const latest = useRef(watch);
    latest.current = watch;
    useEffect(() => {
        setState((current) => syncPromptHistory(current, latest.current));
    }, [watch.agentId, watch.loaded, watch.history, watch.live.length]);
    const remember = useCallback((sent: SentPrompt) => {
        setState((current) => rememberPrompt(syncPromptHistory(current, latest.current), sent));
    }, []);
    const forget = useCallback((requestId: string) => {
        setState((current) => forgetPrompt(current, requestId));
    }, []);
    const forgetWithdrawn = useCallback((text: string) => {
        setState((current) => forgetWithdrawnPrompt(current, text));
    }, []);
    const prompts = useMemo(() => state.agentId === watch.agentId ? state.entries.map((entry) => entry.text) : [], [state.agentId, state.entries, watch.agentId]);
    const identities = useMemo(() => state.agentId === watch.agentId ? state.entries.map((entry) => entry.id) : [], [state.agentId, state.entries, watch.agentId]);
    return { prompts, identities, remember, forget, forgetWithdrawn };
}
