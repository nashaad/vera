import { TITLE_PROMPT } from "../../src/host/titles/title-text.ts";
import { emptyUsage, type ModelAdapter, type ModelRequest } from "../../src/model/types.ts";
import { FauxAdapter } from "./faux-adapter.ts";

/** Answers conversation-naming calls itself, so a scripted adapter sees only the turns under test. */
export function skipTitles(adapter: ModelAdapter): ModelAdapter {
    return {
        stream(request: ModelRequest) {
            if (request.systemPrompt !== TITLE_PROMPT) return adapter.stream(request);
            return new FauxAdapter([{
                role: "assistant", content: [{ type: "text", text: "Crow" }],
                source: { provider: "faux", api: "scripted", model: "test" }, usage: emptyUsage(), stopReason: "stop",
            }]).stream(request);
        },
    };
}
