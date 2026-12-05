import { useCallback, useEffect, useRef, useState } from "react";

import { HandIcon, WarningIcon } from "../components/Icons.tsx";
import { sandboxInspectionLine } from "../../../../src/sandbox/inspection.ts";
import { usePopoverPlacement } from "../components/usePopoverPlacement.ts";
import {
    defaultModeCommand,
    FULL_ACCESS,
    modeLabel,
    offeredModeOptions,
    removeGrantCommand,
    removePreferenceCommand,
    sessionModeCommand,
    type ApprovalState,
    type StandingPermission,
} from "../session/permissions.ts";
import { ApprovalMenu, modeChoices } from "./ApprovalMenu.tsx";
import { ApprovalStanding } from "./ApprovalStanding.tsx";
import { useFullAccessOffered } from "../session/fullAccess.ts";
import { freshRequestId } from "./requests.ts";
import { FULL_ACCESS_OFF, resolveModeArgument } from "./slash/args.ts";
import { PILL_DONE, usePillRequests } from "./slash/pillRequests.ts";
import { useMenuDismiss } from "./useMenuDismiss.ts";

export interface ApprovalPillProps {
    readonly approval: ApprovalState | undefined;
    // The requestId of the last permissions change the session refused.
    readonly refused: string | undefined;
    readonly send: (line: string) => void;
    readonly enabled: boolean;
    readonly running: boolean;
    readonly onDefaultSaved?: () => void;
}

const REFUSED = "Vera refused that change.";
const PENDING = "The change applies when the running turn ends.";

// The approval mode of one session, with the menu that changes it and what it has allowed.
export function ApprovalPill({ approval, refused, send, enabled, running, onDefaultSaved }: ApprovalPillProps) {
    const [open, setOpen] = useState(false);
    const [sentId, setSentId] = useState<string | undefined>(undefined);
    const root = useRef<HTMLDivElement>(null);
    const saveRequest = useRef<string | undefined>(undefined);
    useEffect(() => {
        const requestId = saveRequest.current;
        if (requestId === undefined) return;
        if (refused === requestId) {
            saveRequest.current = undefined;
        } else if (approval?.requestId === requestId) {
            saveRequest.current = undefined;
            onDefaultSaved?.();
        }
    }, [approval?.requestId, refused, onDefaultSaved]);
    const close = useCallback(() => setOpen(false), []);
    useMenuDismiss(open, root, close);
    const placed = usePopoverPlacement(open, root);

    const wasRefused = sentId !== undefined && refused === sentId;
    const waiting = running && approval?.pending === true && approval.requestId === sentId;
    const disabled = !enabled || approval === undefined;

    // A mode change closes the menu; removing a permission leaves it open so several can be removed.
    const dispatch = (kind: string, line: (requestId: string) => string, closeMenu: boolean, savesDefault = false): void => {
        const requestId = freshRequestId(kind);
        if (savesDefault) saveRequest.current = requestId;
        setSentId(requestId);
        send(line(requestId));
        if (closeMenu) setOpen(false);
    };

    const fullAccess = useFullAccessOffered();
    // /permissions changes the default for every session, as it does in the terminal.
    usePillRequests("approval", (argument) => {
        if (disabled || approval === undefined) return { done: false, message: "The session has not reported its approval mode yet" };
        if (argument.trim().length === 0) {
            setOpen(true);
            return PILL_DONE;
        }
        const resolved = resolveModeArgument(approval.modes, argument, fullAccess);
        if (resolved.kind === "off") return { done: false, message: FULL_ACCESS_OFF };
        if (resolved.kind === "unknown") return { done: false, message: `Permission modes: ${resolved.modes.join(", ")}` };
        dispatch("mode", (id) => defaultModeCommand(id, resolved.mode), false, true);
        return PILL_DONE;
    });

    const label = approval === undefined ? "Approvals" : modeLabel(approval.mode);
    const hint = wasRefused
        ? REFUSED
        : waiting
            ? PENDING
            : approval === undefined
                ? "The session has not reported its approval mode yet"
                : "Choose how tool calls are approved";

    return (
        <div className="approval-picker" ref={root}>
            <button
                type="button"
                className="pill-button"
                data-mode={approval?.mode}
                aria-haspopup="menu"
                aria-expanded={open}
                title={`${label}\n${hint}`}
                disabled={disabled}
                onClick={() => setOpen(!open)}
            >
                <HandIcon className="pill-icon" />
                <span className="pill-label">{label}</span>
                {waiting ? <span className="pill-sub">after this turn</span> : null}
            </button>
            {open && approval !== undefined ? (
                <ApprovalMenu style={placed} choices={modeChoices(offeredModeOptions(approval.modes, fullAccess, approval.mode), approval.mode, (mode) => dispatch("mode", (id) => sessionModeCommand(id, mode), true))}>
                    {approval.mode === FULL_ACCESS && !fullAccess ? null : (
                        <>
                            <div className="menu-separator" />
                            <button
                                type="button"
                                role="menuitem"
                                className="menu-item approval-item"
                                onClick={() => dispatch("mode", (id) => defaultModeCommand(id, approval.mode), true, true)}
                            >
                                <span className="menu-check" />
                                <span className="approval-item-body">
                                    <span className="approval-item-name">Make this the default for new sessions</span>
                                </span>
                            </button>
                        </>
                    )}
                    <p className="approval-note">
                        {sandboxInspectionLine(approval.sandbox, approval.mode)}
                    </p>
                    <ApprovalStanding
                        heading="Your rules (permission_rules)"
                        entries={approval.rules ?? []}
                    />
                    <ApprovalStanding
                        heading="This session allows"
                        entries={approval.grants}
                        onRemove={(entry: StandingPermission) => dispatch("permission", (id) => removeGrantCommand(id, entry.id), false)}
                    />
                    <ApprovalStanding
                        heading="Every session allows"
                        entries={approval.preferences}
                        onRemove={(entry: StandingPermission) => dispatch("permission", (id) => removePreferenceCommand(id, entry.id), false)}
                    />
                    {approval.warning === undefined ? null : (
                        <p className="approval-note">
                            <WarningIcon className="approval-note-icon" />
                            {approval.warning}
                        </p>
                    )}
                    {wasRefused ? <p className="approval-note approval-refused">{REFUSED}</p> : null}
                </ApprovalMenu>
            ) : null}
        </div>
    );
}
