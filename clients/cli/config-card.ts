import { AIRLOCK_FLAG_LINE, AIRLOCK_FLAG_REASON } from "../../src/config/airlock.ts";
import { airlockAfterRemoval, airlockFlagIn, listAirlockFlag } from "../../src/config/airlock-repair.ts";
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

export const AIRLOCK_OFF_QUESTION = "Turn Airlock off? Tools would then run on this computer, not in the VM.";

export const AIRLOCK_BLOCKED_LINE = "No tools will run until this is fixed.";

export interface AirlockFixStep {
    readonly say: string;
    readonly line: string;
}

export const AIRLOCK_OPT_IN_LINES = [
    "Your config turns Airlock on but has not opted in to the experimental version.",
    "No tools will run until you choose.",
] as const;

/** True when Airlock is switched on readably and only the experimental flag is missing. */
export function needsAirlockOptIn(error: VeraConfigError): boolean {
    return error.reason === AIRLOCK_FLAG_REASON;
}

/** Lists the flag in config.json where it can, and says what is left for the person to do. */
export function airlockOptInStep(path: string): AirlockFixStep {
    const say = listAirlockFlag(path)
        ? "To use it, set this in config.json:"
        : "To use it, add this line to config.json:";
    return { say, line: AIRLOCK_FLAG_LINE };
}

/** The lines to type to repair an unreadable setting and keep Airlock on. */
export function airlockFixSteps(error: VeraConfigError): AirlockFixStep[] {
    const entry = {
        say: error.field === "airlock.enabled" || error.field === "airlock"
            ? "To keep Airlock on, the airlock entry needs this line:"
            : `To keep Airlock on, fix ${error.field} and keep this line in the airlock entry:`,
        line: `"enabled": true`,
    };
    if (airlockFlagIn(error.path)) return [entry];
    return [entry, { say: "Also set this in config.json:", line: AIRLOCK_FLAG_LINE }];
}

const AIRLOCK_OFF_CHOICES = [
    { key: "y", label: "turn Airlock off" },
    { key: "n", label: "keep it on, no tools run", isDefault: true },
] as const;

export function airlockOffCard(error: VeraConfigError): StartupCard {
    if (needsAirlockOptIn(error)) return airlockOptInCard(error.path);
    const steps = airlockFixSteps(error).flatMap((step) => [step.say, "", { command: step.line }, ""]);
    return {
        kind: "error",
        title: "Vera cannot read an Airlock setting",
        rows: configRows(error),
        body: [AIRLOCK_BLOCKED_LINE, ...steps, AIRLOCK_OFF_QUESTION],
        choices: AIRLOCK_OFF_CHOICES,
    };
}

function airlockOptInCard(path: string): StartupCard {
    const step = airlockOptInStep(path);
    return {
        kind: "error",
        title: "Airlock is experimental",
        rows: [{ label: "file", value: path }],
        body: [...AIRLOCK_OPT_IN_LINES, "", step.say, "", { command: step.line }, "", AIRLOCK_OFF_QUESTION],
        choices: AIRLOCK_OFF_CHOICES,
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
