import { useCallback, useEffect, useRef, useState } from "react";

import { folderName } from "../protocol/sessionGroups.ts";
import { addFolderCommand, folderRefusalText } from "../session/folders.ts";
import { HOST_CAPABILITY_SESSION_FOLDERS, type SessionWatch } from "../session/model.ts";
import type { PendingPrompt } from "../session/pendingPrompt.ts";
import { freshRequestId } from "./requests.ts";
import { NO_ANSWER } from "./slash/run.ts";

const ANSWER_WAIT_MS = 10_000;
const NOT_SUPPORTED = "The running Vera cannot add folders, so the message was not sent.";

export interface FirstTurnFolders {
    // True while the held first prompt waits for its folders.
    readonly adding: boolean;
    readonly sendAfterFolders: (pending: PendingPrompt) => void;
}

interface Gate {
    readonly prompt: PendingPrompt;
    readonly waiting: readonly string[];
    readonly path: string;
    readonly requestId: string;
    readonly refused: readonly string[];
}

export interface FirstTurnFoldersInput {
    readonly watch: SessionWatch;
    readonly send: (line: string) => void;
    readonly startPending: (pending: PendingPrompt) => void;
    readonly restorePending: (pending: PendingPrompt, reason: string) => void;
}

// Adds the folders picked in New Chat one at a time, so the first turn already has them.
// Any refusal gives the prompt back unsent; folders already added stay added.
export function useFirstTurnFolders({ watch, send, startPending, restorePending }: FirstTurnFoldersInput): FirstTurnFolders {
    const gate = useRef<Gate | undefined>(undefined);
    const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
    const [adding, setAdding] = useState(false);
    const latest = useRef(restorePending);
    latest.current = restorePending;

    const finish = useCallback((): void => {
        gate.current = undefined;
        clearTimeout(timer.current);
        setAdding(false);
    }, []);

    const addNext = useCallback((prompt: PendingPrompt, folders: readonly string[], refused: readonly string[]): void => {
        clearTimeout(timer.current);
        const [path, ...waiting] = folders;
        if (path === undefined) {
            finish();
            // The folders are dealt with, so giving the prompt back does not mention them again.
            const { addedFolders: _added, ...rest } = prompt;
            if (refused.length === 0) startPending(rest);
            else latest.current(rest, `The message was not sent. ${refused.join(" ")}`);
            return;
        }
        const requestId = freshRequestId("folder");
        gate.current = { prompt, waiting, path, requestId, refused };
        setAdding(true);
        timer.current = setTimeout(() => {
            finish();
            latest.current(prompt, NO_ANSWER);
        }, ANSWER_WAIT_MS);
        send(addFolderCommand(requestId, path));
    }, [send, startPending, finish]);

    const sendAfterFolders = useCallback((pending: PendingPrompt): void => {
        const folders = pending.addedFolders ?? [];
        if (folders.length === 0) startPending(pending);
        else if (!watch.capabilities.includes(HOST_CAPABILITY_SESSION_FOLDERS)) latest.current(pending, NOT_SUPPORTED);
        else addNext(pending, folders, []);
    }, [watch.capabilities, startPending, addNext]);

    useEffect(() => {
        const current = gate.current;
        if (current === undefined) return;
        const refusal = watch.folderRefusals?.find((candidate) => candidate.requestId === current.requestId);
        if (refusal !== undefined) {
            const line = `${folderName(current.path)}: ${folderRefusalText(refusal.reason)}`;
            addNext(current.prompt, current.waiting, [...current.refused, line]);
        } else if (watch.foldersRequestId === current.requestId) {
            addNext(current.prompt, current.waiting, current.refused);
        }
    }, [watch.foldersRequestId, watch.folderRefusals, addNext]);

    useEffect(() => () => clearTimeout(timer.current), []);

    return { adding, sendAfterFolders };
}
