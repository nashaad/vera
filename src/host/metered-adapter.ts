import { priceModelCall } from "../model/call-price.ts";
import type { ModelPricing } from "../model/catalog-shape.ts";
import { ModelEventStream } from "../model/stream.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
    type ModelStream,
} from "../model/types.ts";
import type { LimitCharge, SessionLimitMeter } from "./session-limits.ts";

export interface ModelPriceSource {
    /** Settles once prices are loaded, or after a bounded wait without them. Never rejects. */
    ready(signal?: AbortSignal): Promise<void>;
    listed(provider: string, model: string, inputTokens: number): ModelPricing | undefined;
}

export interface MeteredAdapterOptions {
    readonly provider: string;
    readonly meter: SessionLimitMeter;
    readonly prices?: ModelPriceSource;
    /** False for a request whose tool calls are never run. */
    readonly runsTools: boolean;
}

/** Charges each finished reply to the meter before the reply is delivered, and refuses requests past a limit. */
export function meteredAdapter(adapter: ModelAdapter, options: MeteredAdapterOptions): ModelAdapter {
    return {
        ...(adapter.supportsImageInput === undefined ? {} : { supportsImageInput: adapter.supportsImageInput }),
        ...(adapter.imageInputSupport === undefined ? {} : {
            imageInputSupport: (model: string) => adapter.imageInputSupport!(model),
        }),
        ...(adapter.supportsImageInputFor === undefined ? {} : {
            supportsImageInputFor: (provider: string, model: string) => adapter.supportsImageInputFor!(provider, model),
        }),
        stream(request: ModelRequest): ModelStream {
            const output = new ModelEventStream();
            void relay(adapter, request, options, output);
            return output;
        },
    };
}

async function relay(
    adapter: ModelAdapter,
    request: ModelRequest,
    options: MeteredAdapterOptions,
    output: ModelEventStream,
): Promise<void> {
    const { provider, meter, prices } = options;
    let terminal = false;
    try {
        const refusal = meter.refusal();
        if (refusal !== undefined) {
            terminal = true;
            output.push({ type: "done", message: emptyReply(provider, request, "aborted", refusal) });
            return;
        }
        if (meter.limits.maxSpendUsd !== undefined) await prices?.ready(request.signal);
        for await (const event of adapter.stream(request)) {
            if (event.type === "done" || event.type === "error") {
                await meter.charge(chargeFor(event.message, request, options));
                terminal = true;
            }
            output.push(event);
        }
        if (!terminal) throw new Error(`Provider ${provider} ended its stream without a terminal event`);
    } catch (error) {
        if (terminal) return;
        const failure = error instanceof Error ? error : new Error(String(error));
        output.push({
            type: "error",
            error: failure,
            message: emptyReply(
                provider, request, request.signal?.aborted === true ? "aborted" : "error", failure.message,
            ),
        });
    }
}

function chargeFor(message: AssistantMessage, request: ModelRequest, options: MeteredAdapterOptions): LimitCharge {
    const { usage } = message;
    const toolCalls = options.runsTools && message.stopReason === "tool_use"
        ? message.content.filter((part) => part.type === "tool_call").length
        : 0;
    const price = priceModelCall(
        { provider: options.provider, model: request.model, timestamp: new Date().toISOString(), usage },
        options.prices?.listed(options.provider, request.model, usage.inputTokens),
    );
    const measured = usage.inputTokens > 0 || usage.outputTokens > 0;
    const completed = message.stopReason !== "error" && message.stopReason !== "aborted";
    // A completed reply without usage has no price, even when its model has a listed rate.
    const unpriced = measured ? price.kind === "unpriced" : completed && price.kind !== "reported";
    return { toolCalls, spendUsd: Math.max(0, price.usd), unpricedCalls: unpriced ? 1 : 0 };
}

function emptyReply(
    provider: string,
    request: ModelRequest,
    stopReason: "aborted" | "error",
    errorMessage: string,
): AssistantMessage {
    return {
        role: "assistant",
        content: [],
        source: { provider, api: "none", model: request.model },
        usage: emptyUsage(),
        stopReason,
        errorMessage,
    };
}
