import {
    defaultVeraConfigPath,
    loadOptionalVeraConfig,
    searchSkipFoldersInvalid,
    VeraConfigError,
} from "../../src/config.ts";
import { loadEffectiveVeraConfig, safeConfigReason } from "../../src/config/effective.ts";
import {
    airlockAfterRemoval,
    airlockEntryProblem,
    errorBesideAirlock,
    isAirlockField,
} from "../../src/config/airlock-repair.ts";
import {
    applyAirlockOff,
    applyConfigSetAside,
    planConfigSetAside,
    type ConfigSetAsidePlan,
} from "../../src/config/set-aside.ts";
import { homeCommandPrefix } from "../../src/host/startup-failure.ts";
import {
    AIRLOCK_BLOCKED_LINE,
    AIRLOCK_OFF_QUESTION,
    AIRLOCK_OPT_IN_LINES,
    airlockFixSteps,
    airlockOffCard,
    airlockOffDoneCard,
    airlockOptInStep,
    needsAirlockOptIn,
    MOVING_AIRLOCK_LINES,
    REMOVING_AIRLOCK_LINES,
    configAdviceCard,
    configDoneCard,
    configQuestionCard,
} from "./config-card.ts";
import type { CardPresenter } from "./startup-prompt.ts";

// Each pass removes one entry, so this only stops a file that keeps producing new failures.
const MAX_SET_ASIDE_STEPS = 25;

export interface ConfigRecoveryIo {
    readonly write: (text: string) => void;
    readonly confirm: (question: string) => Promise<boolean>;
    // A person at a terminal gets cards in place of the plain text and the [y/N] line.
    readonly cards?: CardPresenter;
    // Told what must still be on screen after the TUI takes the terminal.
    readonly notice?: (text: string) => void;
}

const AIRLOCK_OFF_NOTICE = "Airlock is now off: tools run on this computer.";

// Only Vera's own config is set aside: a repo file the error names is the user's to edit.
export function isDefaultConfigError(error: unknown): error is VeraConfigError {
    return error instanceof VeraConfigError
        && error.path === defaultVeraConfigPath();
}

/**
 * The one command that gets Vera running when nobody is there to answer a
 * prompt, or undefined when the failing file is not Vera's own config.
 */
export function configFixCommand(error: VeraConfigError): string | undefined {
    const fix = configFixParts(error);
    return fix === undefined ? undefined : `To ${fix.effect}, run: ${fix.command}`;
}

export function configFixParts(
    error: VeraConfigError,
): { readonly effect: string; readonly command: string } | undefined {
    if (!isDefaultConfigError(error) || isAirlockField(error.field)) return undefined;
    const plan = planConfigSetAside(error);
    if (plan !== undefined && movingAffectsAirlock(plan) !== undefined) return undefined;
    return {
        effect: plan?.kind === "entry"
            ? `set aside ${plan.field} and keep the rest (a copy of the file is saved first)`
            : "move it aside to a backup and start with first-run setup",
        command: `${homeCommandPrefix()}vera doctor --config --yes`,
    };
}

export function checkConfigForExplicitRepair(): void {
    const config = loadOptionalVeraConfig();
    if (config === undefined || !searchSkipFoldersInvalid(config)) return;
    const diagnostic = loadEffectiveVeraConfig()?.diagnostics.find((entry) =>
        entry.field === "search" || entry.field === "search.skip_folders" || entry.field.startsWith("search.skip_folders[")
    );
    const field = diagnostic?.field ?? "search";
    const reason = diagnostic?.detail ?? "invalid setting";
    throw new VeraConfigError(defaultVeraConfigPath(), `${field}: ${reason}`, field, reason);
}

export interface ConfigRecoveryOutcome {
    // The failure still standing, or undefined when Vera's config now loads.
    readonly error: VeraConfigError | undefined;
    // True when the failure was already printed with its advice, so the caller prints nothing more.
    readonly reported: boolean;
}

/**
 * Offers to set aside what the config failed on, one entry at a time, until the
 * config loads or the user declines.
 */
export async function recoverConfig(
    error: VeraConfigError,
    io: ConfigRecoveryIo,
    options: { readonly assumeYes?: boolean; readonly validate?: () => unknown } = {},
): Promise<ConfigRecoveryOutcome> {
    let current = error;
    for (let step = 0; step < MAX_SET_ASIDE_STEPS; step += 1) {
        if (isDefaultConfigError(current) && isAirlockField(current.field)) {
            if (options.assumeYes === true) {
                // Yes to everything never answers for Airlock; whatever else is wrong is still set aside.
                const other = errorBesideAirlock(current.path);
                if (other !== undefined) {
                    current = other;
                    continue;
                }
                io.write(`${current.message}\n${configAdvice(current)}\n`);
                return { error: current, reported: true };
            }
            if (!await offerAirlockOff(current, io)) return { error: current, reported: true };
            const next = configFailure(options.validate);
            if (next === undefined) return { error: undefined, reported: true };
            current = next;
            continue;
        }
        const plan = isDefaultConfigError(current)
            ? planConfigSetAside(current)
            : undefined;
        if (plan === undefined) return { error: current, reported: false };
        const cards = options.assumeYes === true ? undefined : io.cards;
        const field = plan.kind === "entry" ? plan.field : undefined;
        const reason = safeConfigReason(current.reason);
        const safe = new VeraConfigError(current.path, field === undefined ? reason : `${field}: ${reason}`, field, reason);
        const airlockAfter = movingAffectsAirlock(plan);
        const airlockLine = airlockAfter === undefined ? undefined : MOVING_AIRLOCK_LINES[airlockAfter];
        if (airlockAfter !== undefined && options.assumeYes === true) {
            io.write(`${safe.message}\n${configAdvice(current)}\n`);
            return { error: current, reported: true };
        }
        if (cards === undefined) io.write(`${safe.message}\n`);
        const approved = options.assumeYes === true
            || (cards === undefined
                ? await io.confirm(`${plan.question}${airlockLine === undefined ? "" : ` ${airlockLine}`} [y/N] `)
                : await cards.ask(configQuestionCard(safe, plan, airlockLine)));
        if (!approved) {
            if (cards === undefined) io.write(`${configAdvice(current)}\n`);
            else cards.show(configAdviceCard(current, configFixParts(current)));
            return { error: current, reported: true };
        }
        const result = applyConfigSetAside(plan);
        if (cards === undefined) io.write(`${result.summary}\n`);
        else cards.show(configDoneCard(current.path, result));
        const next = configFailure(options.validate);
        if (next === undefined) return { error: undefined, reported: true };
        current = next;
    }
    return { error: current, reported: false };
}

function configFailure(validate: (() => unknown) | undefined): VeraConfigError | undefined {
    try {
        (validate ?? loadOptionalVeraConfig)();
        return undefined;
    } catch (error) {
        if (error instanceof VeraConfigError) return error;
        throw error;
    }
}

function movingAffectsAirlock(plan: ConfigSetAsidePlan): "on" | "off" | undefined {
    return plan.kind === "file" ? airlockAfterRemoval(plan.path) : undefined;
}

// True when the person chose to turn Airlock off and the file now says so.
async function offerAirlockOff(error: VeraConfigError, io: ConfigRecoveryIo): Promise<boolean> {
    let approved: boolean;
    if (io.cards === undefined) {
        io.write(needsAirlockOptIn(error)
            ? `${airlockOptInText(error.path)}\n`
            : `${error.message}\n${AIRLOCK_BLOCKED_LINE}\n${airlockFixText(error)}\n`);
        approved = await io.confirm(`${AIRLOCK_OFF_QUESTION} [y/N] `);
    } else {
        approved = await io.cards.ask(airlockOffCard(error));
    }
    if (!approved) return false;
    const { backupPath } = applyAirlockOff(error.path);
    io.notice?.(AIRLOCK_OFF_NOTICE);
    if (io.cards === undefined) {
        io.write(`${AIRLOCK_OFF_NOTICE} The file before the change is at ${backupPath}.\n`);
    } else {
        io.cards.show(airlockOffDoneCard(error.path, backupPath));
    }
    return true;
}

/**
 * Before the TUI opens: an unreadable `airlock` entry blocks every tool, so say
 * so, and ask a person at a terminal whether to turn Airlock off. No `io` means
 * nobody may answer.
 */
export async function settleAirlockBeforeStart(
    io: ConfigRecoveryIo | undefined,
    write: (text: string) => void,
): Promise<void> {
    const error = airlockEntryProblem(defaultVeraConfigPath());
    if (error === undefined) return;
    if (io === undefined) write(`${error.message}\n${configAdvice(error)}\n`);
    else await offerAirlockOff(error, io);
}

// What follows the message: where to fix it, and the command for when nobody can answer a prompt.
export function configAdvice(error: VeraConfigError): string {
    if (isDefaultConfigError(error) && isAirlockField(error.field)) return airlockAdvice(error);
    const after = isDefaultConfigError(error) && planConfigSetAside(error)?.kind === "file"
        ? airlockAfterRemoval(error.path)
        : undefined;
    if (after !== undefined) return `Fix ${error.path} and run Vera again. ${REMOVING_AIRLOCK_LINES[after]}`;
    const command = configFixCommand(error);
    return `Fix or remove ${error.path} and run Vera again.`
        + (command === undefined ? "" : `\n${command}`);
}

function airlockFixText(error: VeraConfigError): string {
    return airlockFixSteps(error).map((step) => `${step.say} ${step.line}`).join("\n");
}

function airlockOptInText(path: string): string {
    const step = airlockOptInStep(path);
    return `${AIRLOCK_OPT_IN_LINES.join(" ")}\nFile: ${path}\n${step.say} ${step.line}`;
}

function airlockAdvice(error: VeraConfigError): string {
    const fix = needsAirlockOptIn(error)
        ? airlockOptInText(error.path)
        : `${AIRLOCK_BLOCKED_LINE} Edit ${error.path}.\n${airlockFixText(error)}`;
    return `${fix}\nTo turn Airlock off and run tools on this computer instead, set "enabled": false there.`;
}
