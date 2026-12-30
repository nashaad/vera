import { HandIcon } from "../components/Icons.tsx";
import { useFullAccessOffered } from "../session/fullAccess.ts";
import { FULL_ACCESS, modeLabel, offeredModeOptions } from "../session/permissions.ts";
import { ApprovalMenu, modeChoices, type ApprovalChoice } from "./ApprovalMenu.tsx";
import type { PermissionControl, PermissionMenuHandlers } from "./permissionControl.ts";
import { FULL_ACCESS_OFF, resolveModeArgument } from "./slash/args.ts";
import { PILL_DONE, usePillRequests } from "./slash/pillRequests.ts";

export interface NewPermissionInput extends PermissionMenuHandlers {
    // The mode picked for the new session; undefined leaves the host default in place.
    readonly mode: string | undefined;
    readonly defaultLabel: string;
    // The host's default mode by name, when it has reported one.
    readonly defaultMode: string | undefined;
    readonly onPick: (mode: string | undefined) => void;
    readonly disabled: boolean;
}

// The approval mode before a session exists. The choice goes to the host when the session is created.
export function useNewPermission({ mode, defaultLabel, defaultMode, onPick, disabled, onOpen, onClose }: NewPermissionInput): PermissionControl {
    const fullAccess = useFullAccessOffered();

    const pick = (next: string | undefined): void => {
        onPick(next);
        onClose();
    };
    usePillRequests("approval", (argument) => {
        if (disabled) return { done: false, message: "The approval mode cannot be changed right now" };
        if (argument.trim().length === 0) {
            onOpen();
            return PILL_DONE;
        }
        const resolved = resolveModeArgument([], argument, fullAccess);
        if (resolved.kind === "off") return { done: false, message: FULL_ACCESS_OFF };
        if (resolved.kind === "unknown") return { done: false, message: `Permission modes: ${resolved.modes.join(", ")}` };
        onPick(resolved.mode);
        return PILL_DONE;
    });
    const choices: readonly ApprovalChoice[] = [
        {
            key: "default",
            Icon: HandIcon,
            label: "Use the default",
            description: `The mode Vera starts new sessions in: ${defaultLabel}`,
            warn: false,
            selected: mode === undefined,
            onSelect: () => pick(undefined),
        },
        ...modeChoices(offeredModeOptions([], fullAccess, mode), mode, (picked) => pick(picked)),
    ];

    const current = mode === undefined ? `Default (${defaultLabel})` : modeLabel(mode);
    return {
        current,
        fullAccess: (mode ?? defaultMode) === FULL_ACCESS,
        disabled,
        title: `${current}\nChoose how tool calls are approved`,
        menu: () => <ApprovalMenu choices={choices} />,
    };
}
