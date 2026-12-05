
import { createFailedRequestCapture } from
    "../../providers/failed-request-capture.ts";
import {
    createAuthStorage,
    credentialFingerprint,
} from "../../providers/auth-storage.ts";
import { createConfiguredModelAdapter } from "../../providers/configured.ts";
import { OpenRouterAllowanceGuard } from
    "../../providers/openrouter-allowance-guard.ts";
import {
    adapterCacheFingerprint,
    applyModelRequestOptions,
    ProviderRoutingAdapter,
    type PrepareModelRequest,
} from "../../providers/routing.ts";
import type { ModelAdapter } from "../../model/types.ts";
import type { VeraConfig } from "../../config.ts";
import { createLiveEffectiveVeraConfigReader } from "../../config/live-effective.ts";

export interface WorkerAdapterOptions {
    readonly config: VeraConfig;
    readonly configPath?: string;
    readonly provider: string;
    readonly projectRoot: string;
    readonly sessionId: string;
}

export function createWorkerAdapterOptions(
    config: VeraConfig,
    configPath: string,
    context: Omit<WorkerAdapterOptions, "config" | "configPath">,
): WorkerAdapterOptions {
    return { ...context, config, configPath };
}

export function createWorkerAdapter(
    options: WorkerAdapterOptions,
): ModelAdapter {
    const authStorage = createAuthStorage();
    const allowanceGuard = new OpenRouterAllowanceGuard();
    const captureFailedRequest = createFailedRequestCapture({
        sessionId: options.sessionId,
    });
    const currentConfig = createLiveEffectiveVeraConfigReader(options.config, {
        ...(options.configPath === undefined ? {} : { path: options.configPath }),
    });
    return new ProviderRoutingAdapter(
        (provider: string) => {
            const config = currentConfig();
            return createConfiguredModelAdapter({
                ...config,
                provider: provider as VeraConfig["provider"],
            }, {
                authStorage,
                openRouterAllowanceGuard: allowanceGuard,
                projectRoot: options.projectRoot,
                captureFailedRequest,
            });
        },
        () => currentConfig().provider,
        (provider: string) => adapterCacheFingerprint(
            currentConfig(),
            credentialFingerprint(authStorage, provider),
            provider,
        ),
        (request, provider) => prepareWithUsableConfig(request, provider, currentConfig()),
    );
}

export function createWorkerRequestPreparer(
    options: Pick<WorkerAdapterOptions, "config" | "configPath">,
): PrepareModelRequest {
    const currentConfig = createLiveEffectiveVeraConfigReader(options.config, {
        ...(options.configPath === undefined ? {} : { path: options.configPath }),
    });
    return (request, provider) => prepareWithUsableConfig(request, provider, currentConfig());
}

function prepareWithUsableConfig(
    request: Parameters<PrepareModelRequest>[0],
    provider: string,
    config: VeraConfig,
): ReturnType<PrepareModelRequest> {
    if (config.model === "") {
        throw new Error("The home config cannot be used. Repair it or complete provider setup before starting a turn.");
    }
    return applyModelRequestOptions(request, config, provider);
}

export { createWorkerAdapter as runWorkerAdapter };

export default createWorkerAdapter;
