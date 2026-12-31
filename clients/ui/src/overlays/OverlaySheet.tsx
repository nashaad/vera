import { useRef, type ComponentType, type ReactNode } from "react";

import { XIcon } from "../components/Icons.tsx";
import { useTabShown } from "../workbench/tab-context.tsx";
import { useSheetLayer } from "./sheetStack.ts";
import { useDefaultAction } from "./useDefaultAction.ts";
import { useHeldFocus } from "./useHeldFocus.ts";

export interface OverlaySheetProps {
    readonly title: ReactNode;
    readonly Icon?: ComponentType<{ readonly className?: string }>;
    // Replaces the small head icon when a sheet needs a larger mark.
    readonly lead?: ReactNode;
    readonly onClose: () => void;
    readonly onEscape?: () => void;
    // A sheet that asks for an answer: it stacks on the open sheet instead of replacing it.
    readonly prompt?: boolean;
    readonly children: ReactNode;
    readonly head?: ReactNode;
    // Buttons for the bottom row; omitted sheets have no foot.
    readonly foot?: ReactNode;
    readonly wide?: boolean;
    // Extra sheet class for size or layout overrides.
    readonly className?: string;
    // Names the sheet for tests and styles, such as "themes".
    readonly name: string;
    // Keeps Tab inside the sheet, and gives focus back to what opened it.
    readonly holdFocus?: boolean;
    // Runs before another sheet is opened. Returning true keeps that sheet from opening.
    readonly beforeReplaced?: () => boolean;
}

// The frame every window-wide sheet shares: scrim, head with a close button, body and an optional foot.
export function OverlaySheet({ title, Icon, lead, onClose, onEscape, prompt = false, children, head, foot, wide = false, className, name, holdFocus = false, beforeReplaced }: OverlaySheetProps) {
    useSheetLayer({ close: onClose, escape: onEscape, prompt, beforeReplaced });
    const sheet = useRef<HTMLDivElement>(null);
    const shown = useTabShown();
    useDefaultAction(sheet, shown);
    useHeldFocus(sheet, holdFocus && shown);

    const titleId = `overlay-${name}-title`;
    return (
        <div
            className="sheet-scrim"
            data-prompt={prompt || undefined}
            // A press on the scrim must not move the focus before the sheet hands it back.
            onMouseDown={(event) => {
                if (event.target === event.currentTarget) event.preventDefault();
            }}
            onClick={(event) => {
                if (event.target === event.currentTarget) onClose();
            }}
        >
            <div
                ref={sheet}
                className={`sheet session-sheet overlay-sheet${className === undefined ? "" : ` ${className}`}`}
                data-overlay={name}
                data-wide={wide}
                // Other keyboard handling stands back for a dialog, which a hidden one must not cause.
                role={shown ? "dialog" : undefined}
                aria-modal={shown || undefined}
                aria-labelledby={titleId}
            >
                <div className="sheet-head">
                    {lead ?? (Icon === undefined ? null : <Icon className="session-sheet-icon" />)}
                    <span className="session-sheet-title" id={titleId}>{title}</span>
                    {head}
                    <button type="button" className="sheet-x" onClick={onClose} aria-label="Close">
                        <XIcon />
                    </button>
                </div>
                <div className="sheet-body session-sheet-body overlay-sheet-body">{children}</div>
                {foot === undefined ? null : <div className="session-sheet-foot">{foot}</div>}
            </div>
        </div>
    );
}
