import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelInputMessage,
    type ModelRequest,
    type ToolCallContent,
} from "../../../src/model/types.ts";
import { TITLE_PROMPT } from "../../../src/host/titles/title-text.ts";
import { FauxAdapter } from "../../support/faux-adapter.ts";

export const journeyHome = {
    config: {
        schema_version: 1,
        provider: "openrouter",
        model: "crow/journey",
        approval_mode: "ask",
        curated_models_url: "",
    },
};

export function textReply(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "crow/journey" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

export function toolReply(call: ToolCallContent): AssistantMessage {
    return {
        role: "assistant",
        content: [call],
        source: { provider: "faux", api: "scripted", model: "crow/journey" },
        usage: emptyUsage(),
        stopReason: "tool_use",
    };
}

export function scriptedModel(responses: readonly AssistantMessage[]): {
    readonly adapter: ModelAdapter;
    readonly requests: readonly (readonly ModelInputMessage[])[];
} {
    const faux = new FauxAdapter(responses);
    const requests: (readonly ModelInputMessage[])[] = [];
    return {
        adapter: {
            stream(request: ModelRequest) {
                if (request.systemPrompt === TITLE_PROMPT) return new FauxAdapter([textReply("")]).stream(request);
                requests.push(structuredClone(request.messages));
                return faux.stream(request);
            },
        },
        requests,
    };
}
