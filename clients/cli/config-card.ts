import { airlockAfterRemoval } from "../../src/config/airlock-repair.ts";
import type { VeraConfigError } from "../../src/config.ts";
import type {
    ConfigSetAsidePlan,
    ConfigSetAsideResult,
} from "../../src/config/set-aside.ts";
import type { StartupCard, StartupCardRow } from "./startup-card.ts";

export function configRows(error: VeraConfigError): StartupCardRow[] {
    return [
        { label: "file", value: error.path },
        ...(error.field === undefined || error.field === ""
            ? []
            : [{ label: "field", value: error.field, bold: true }]),
        { label: "reason", value: error.reason },
    ];
}

// Said with the offer to move config.json away, by what Airlock would be afterwards.
export const MOVING_AIRLOCK_LINES = {
    off: "This turns Airlock off: tools would run on this computer.",
    on: "The new config.json has Airlock on with its default settings.",
} as const;

export const REMOVING_AIRLOCK_LINES = {
    off: "Removing the file turns Airlock off.",
    on: "Removing the file keeps Airlock on with its default settings.",
} as const;

export function configQuestionCard(
    error: VeraConfigError,
    plan: ConfigSetAsidePlan,
    airlockLine?: string,
): StartupCard {
    const entry = plan.kind === "entry";
    return {
        kind: "error",
        title: "Vera can't start",
        rows: configRows(error),
        body: [...airlockLine === undefined ? [] : [airlockLine], ...entry
            ? [
                `Set aside ${plan.field} and start Vera?`,
                "A backup is saved first.",
                "Once Vera starts, ask it to fix the entry from the backup.",
            ]
            : [
                "Move the config file aside and start with first-run setup?",
                "The file is kept as a backup beside it.",
                "Once Vera starts, ask it to restore your settings from the backup.",
            ]],
        choices: [
            { key: "y", label: entry ? "set aside and start" : "move aside and start" },
            { key: "n", label: "quit", isDefault: true },
        ],
    };
}

export const AIRLOCK_OFF_QUESTION = "Or turn Airlock off and run tools on this computer?";

/** What is wrong and the line to type, for the card and for plain text. */
export function airlockFixLines(field: string | undefined): [string, string] {
    return [
        "No tools will run until this is fixed.",
        field === "airlock.enabled" || field === "airlock"
            ? "To keep Airlock on, the airlock entry needs this line:"
            : `To keep Airlock on, fix ${field} and keep this line in the airlock entry:`,
    ];
}

export const AIRLOCK_ON_LINE = `"enabled": true`;

export function airlockOffCard(error: VeraConfigError): StartupCard {
    const [blocked, keep] = airlockFixLines(error.field);
    return {
        kind: "error",
        title: "Vera cannot read an Airlock setting",
        rows: configRows(error),
        body: [blocked, keep, "", { command: AIRLOCK_ON_LINE }, "", AIRLOCK_OFF_QUESTION],
        choices: [
            { key: "y", label: "turn Airlock off" },
            { key: "n", label: "change nothing", isDefault: true },
        ],
    };
}

export function airlockOffDoneCard(path: string, backupPath: string): StartupCard {
    return {
        kind: "done",
        title: "Airlock is now off: tools run on this computer",
        rows: [
            { label: "file", value: path },
            { label: "backup", value: backupPath },
        ],
    };
}

export function configDoneCard(
    path: string,
    result: ConfigSetAsideResult,
): StartupCard {
    return {
        kind: "done",
        title: result.kind === "entry" ? `Removed ${result.field}` : "Moved the config file aside",
        rows: [
            { label: "file", value: path },
            { label: "backup", value: result.backupPath },
        ],
    };
}

export function configAdviceCard(
    error: VeraConfigError,
    fix: { readonly effect: string; readonly command: string } | undefined,
): StartupCard {
    return {
        kind: "error",
        compact: true,
        title: "Vera did not start",
        body: fix === undefined
            ? [`Fix ${error.path} and run Vera again. ${REMOVING_AIRLOCK_LINES[airlockAfterRemoval(error.path) ?? "off"]}`]
            : [`Fix or remove ${error.path} and run Vera again.`, "", `To ${fix.effect}, run:`, "", { command: fix.command }],
    };
}
