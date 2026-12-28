import { useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type ReactNode, type RefObject } from "react";

import { ArrowUpIcon, PlusIcon, SquareIcon } from "../components/Icons.tsx";
import { pastedFilePaths } from "./images.ts";
import { useNoteDrop } from "./useNoteDrop.ts";
import { SlashMenu, slashOptionId, SLASH_MENU_ID, type SlashMenuView } from "./slash/SlashMenu.tsx";
import { useComposerFit } from "./useComposerFit.ts";

export type SendButtonMode = "send" | "stop";

export interface ComposerBoxProps {
    readonly text: string;
    readonly onText: (text: string) => void;
    readonly placeholder: string;
    readonly disabled: boolean;
    readonly onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
    readonly buttonMode: SendButtonMode;
    readonly buttonEnabled: boolean;
    readonly onPress: () => void;
    // Files dropped on the box or pasted into it, and image paths pasted as text. Without onAttach there is no attach button.
    readonly onFiles?: (files: readonly File[]) => void;
    readonly onPaths?: (paths: readonly string[]) => void;
    // A note dragged from the Notes page, by id.
    readonly onNote?: (noteId: string) => void;
    readonly onAttach?: () => void;
    readonly attachEnabled: boolean;
    readonly autoFocus?: boolean;
    // Controls drawn after the attach button, such as the approval pill.
    readonly barStart?: ReactNode;
    // Controls drawn just before the send button, such as the model and effort pills.
    readonly barEnd?: ReactNode;
    // The dictation button, drawn before the send button.
    readonly dictation?: ReactNode;
    // The slash command menu, while it is open, and what the box does when it loses focus.
    readonly slash?: SlashMenuView;
    readonly onBlur?: () => void;
    readonly inputRef?: RefObject<HTMLTextAreaElement | null>;
}

export function ComposerBox({
    text,
    onText,
    placeholder,
    disabled,
    onKeyDown,
    buttonMode,
    buttonEnabled,
    onPress,
    onFiles,
    onPaths,
    onNote,
    onAttach,
    attachEnabled,
    barStart,
    barEnd,
    dictation,
    slash,
    onBlur,
    inputRef,
    autoFocus = true,
}: ComposerBoxProps) {
    const [dropping, setDropping] = useState(false);
    const box = useRef<HTMLDivElement>(null);
    const bar = useRef<HTMLDivElement>(null);
    useComposerFit(bar);
    const stop = buttonMode === "stop";
    const activeEntry = slash?.entries[slash.active];
    // Each box has its own drop id, so a drag over one chat highlights only that box.
    const dropId = useId();
    const note = useNoteDrop(dropId, !disabled && onNote !== undefined, (noteId) => onNote?.(noteId));
    const noteOver = note.over && !disabled && onNote !== undefined;

    const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
        note.props.onDragOver?.(event);
        if (!attachEnabled || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDropping(true);
    };
    const onDrop = (event: DragEvent<HTMLDivElement>): void => {
        note.props.onDrop?.(event);
        setDropping(false);
        if (!attachEnabled || onFiles === undefined || event.dataTransfer.files.length === 0) return;
        event.preventDefault();
        onFiles([...event.dataTransfer.files]);
    };
    const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
        if (!attachEnabled || onFiles === undefined || onPaths === undefined) return;
        if (event.clipboardData.files.length > 0) {
            event.preventDefault();
            onFiles([...event.clipboardData.files]);
            return;
        }
        const paths = pastedFilePaths(event.clipboardData.getData("text/plain"));
        if (paths.length === 0) return;
        event.preventDefault();
        onPaths(paths);
    };

    return (
        <div
            className="composer"
            ref={box}
            data-dropping={dropping || noteOver}
            onDragOver={onDragOver}
            onDragLeave={(event) => {
                note.props.onDragLeave?.(event);
                setDropping(false);
            }}
            onDrop={onDrop}
        >
            <textarea
                ref={inputRef}
                className="composer-input"
                rows={2}
                autoFocus={autoFocus}
                value={text}
                placeholder={placeholder}
                disabled={disabled}
                onChange={(event) => onText(event.target.value)}
                onKeyDown={onKeyDown}
                onBlur={onBlur}
                onPaste={onPaste}
                {...(activeEntry === undefined
                    ? {}
                    : { "aria-controls": SLASH_MENU_ID, "aria-expanded": true, "aria-activedescendant": slashOptionId(activeEntry) })}
            />
            {slash === undefined ? null : <SlashMenu view={slash} anchor={box} />}
            <div className="composer-bar" ref={bar}>
                {onAttach === undefined ? null : (
                    <button
                        type="button"
                        className="round-button"
                        title="Attach files"
                        aria-label="Attach files"
                        disabled={!attachEnabled}
                        onClick={onAttach}
                    >
                        <PlusIcon className="round-icon" />
                    </button>
                )}
                {barStart}
                <span className="grow" />
                {barEnd}
                {dictation}
                <button
                    type="button"
                    className="send-button"
                    data-mode={buttonMode}
                    title={stop ? "Stop this turn" : "Send"}
                    aria-label={stop ? "Stop this turn" : "Send"}
                    disabled={!buttonEnabled}
                    onClick={onPress}
                >
                    {stop ? <SquareIcon className="send-icon" /> : <ArrowUpIcon className="send-icon" />}
                </button>
            </div>
        </div>
    );
}
