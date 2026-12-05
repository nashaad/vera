import { updateVeraConfigDefaults } from "../config.ts";
import { loadEffectiveVeraConfig } from "../config/effective.ts";
import { replaceInvalidConfigForSetup, type SetupConfigSelection } from "../config/setup-save.ts";
import { fileReadStamp } from "../store/read-cache.ts";
import type { ModelOperationResult } from "../model/model-operations.ts";
import { keepVerifiedModel, setPoolMembership } from "../model/pool-file-store.ts";
import type { LearnedFacts } from "../model/pool-file.ts";
import { deepSeekCatalogModels } from "../model/deepseek-catalog.ts";

export interface SelectOnboardingModelOptions {
    readonly provider: string;
    readonly model: string;
    readonly configPath: string;
    readonly poolPath: string;
    readonly verify: () => Promise<(ModelOperationResult & { readonly learned?: LearnedFacts }) | undefined>;
    readonly declaration?: SetupConfigSelection["declaration"];
    readonly endpoint?: string;
    readonly signal?: AbortSignal;
    readonly isCurrent?: () => boolean;
    readonly commitSetupConfig?: (replace: () => void) => void;
    readonly onSetupSaved?: () => void;
}

export async function selectOnboardingModel(options: SelectOnboardingModelOptions): Promise<void> {
    const setupRequired = loadEffectiveVeraConfig({ path: options.configPath })?.setupRequired === true;
    const stamp = setupRequired ? fileReadStamp(options.configPath) : undefined;
    if (setupRequired && stamp === undefined) throw new Error("The home config cannot be read. Repair it before setup.");
    options.signal?.throwIfAborted();
    const result = await options.verify();
    options.signal?.throwIfAborted();
    if (options.isCurrent?.() === false) throw new Error("Provider connection changed; verification discarded.");
    if (result?.status !== "passed" || result.provider !== options.provider || result.model !== options.model) {
        throw new Error(result?.reason ?? "The model did not answer");
    }
    if (setupRequired && fileReadStamp(options.configPath) !== stamp) {
        throw new Error("The home config changed during setup. Review it and try again.");
    }
    const defaultEffort = options.provider === "deepseek"
        ? deepSeekCatalogModels().find((model) => model.id === options.model)?.default_level
        : undefined;
    if (setupRequired) {
        replaceInvalidConfigForSetup(options.configPath, stamp!, {
            provider: options.provider,
            model: options.model,
            ...(defaultEffort === undefined ? {} : { reasoningEffort: defaultEffort }),
            ...(options.declaration === undefined ? {} : { declaration: options.declaration }),
            ...(options.endpoint === undefined ? {} : { endpoint: options.endpoint }),
        }, options.commitSetupConfig);
        options.onSetupSaved?.();
        keepVerifiedModel(`${options.provider}/${options.model}`, result.learned ?? {}, { path: options.poolPath });
    } else {
        setPoolMembership([`${options.provider}/${options.model}`], true, { path: options.poolPath });
        updateVeraConfigDefaults({ provider: options.provider, model: options.model,
            reasoning_effort: defaultEffort ?? null }, { path: options.configPath });
    }
}
