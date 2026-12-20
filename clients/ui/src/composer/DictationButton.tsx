import type { RefObject } from "react";

import { useDictation } from "./useDictation.ts";

export interface DictationButtonProps {
    readonly inputRef: RefObject<HTMLTextAreaElement | null>;
    readonly text: string;
    readonly onText: (text: string) => void;
    readonly onNotice?: (message: string | undefined) => void;
    readonly disabled?: boolean;
}

export function DictationButton({ inputRef, text, onText, onNotice, disabled = false }: DictationButtonProps) {
    const dictation = useDictation({
        inputRef,
        text,
        onText,
        ...(onNotice === undefined ? {} : { onNotice }),
    });
    if (!dictation.available) return null;
    const recording = dictation.state === "recording";
    const busy = dictation.state === "installing" || dictation.state === "transcribing";
    const label = recording
        ? "Stop dictating"
        : dictation.state === "installing"
            ? "Downloading the voice model"
            : dictation.state === "transcribing"
                ? "Transcribing"
                : "Dictate";
    return (
        <button
            type="button"
            className="round-button"
            data-recording={recording}
            title={label}
            aria-label={label}
            aria-pressed={recording}
            disabled={disabled || busy}
            onClick={dictation.toggle}
            style={recording
                ? { color: "var(--vera-danger)", borderColor: "var(--vera-danger)" }
                : undefined}
        >
            {busy
                ? <span className="session-spinner" aria-hidden="true" />
                : recording
                    ? <StopIcon />
                    : <MicIcon />}
        </button>
    );
}

function MicIcon() {
    return (
        <svg className="round-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="9" y="3" width="6" height="11" rx="3" />
            <path d="M5 11a7 7 0 0 0 14 0" />
            <path d="M12 18v3" />
        </svg>
    );
}

function StopIcon() {
    return (
        <svg className="round-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <rect x="7" y="7" width="10" height="10" rx="1.5" />
        </svg>
    );
}
