import { expect, test } from "bun:test";

import { ModelEventStream } from "../../src/model/stream.ts";
import { OpenAICodexStreamDecoder } from "../../src/providers/openai-codex-stream.ts";

const source = {
    provider: "openai-codex",
    api: "responses",
    model: "gpt-5.6-sol",
} as const;

test("a decoder built without a label keeps the OpenAI Codex wording", () => {
    const failed = new OpenAICodexStreamDecoder(source, new ModelEventStream());

    expect(() => failed.accept({
        type: "response.failed",
        response: {},
    })).toThrow("OpenAI Codex stream failed");

    const unfinished = new OpenAICodexStreamDecoder(source, new ModelEventStream());

    expect(() => unfinished.finish())
        .toThrow("OpenAI Codex stream ended without response.completed");
});
