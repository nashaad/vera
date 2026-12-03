import { writeFileSync } from "node:fs";
import type { AssistantMessage, ModelAdapter, ModelRequest } from "../../../src/model/types.ts";
import { FauxAdapter } from "../../support/faux-adapter.ts";

interface Options {
    readonly readyPath: string;
    readonly response: AssistantMessage;
}

export default function createAdapter(value: unknown): ModelAdapter {
    const options = value as Options;
    const faux = new FauxAdapter([options.response, options.response]);
    let calls = 0;
    return {
        stream(request: ModelRequest) {
            calls += 1;
            if (calls === 2) {
                writeFileSync(options.readyPath, "ready");
                const deadline = Date.now() + 1600;
                while (Date.now() < deadline) {}
            }
            return faux.stream(request);
        },
    };
}
