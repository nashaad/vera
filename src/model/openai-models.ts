import type { ModelDetails } from "./model-details.ts";

// The /v1/models listing includes families served by other endpoints, which the
// Responses API answers with a wrong-model error. An id models.dev does not describe is dropped.
export function isOpenAIChatModelId(_id: string, known?: ModelDetails): boolean {
    return known !== undefined
        && known.tool_call !== false
        && (known.output_modalities === undefined || known.output_modalities.includes("text"));
}
