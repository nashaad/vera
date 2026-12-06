import type { JsonValue } from "../../src/sdk/json.ts";
import { ProjectRefusal } from "./store/refusal.ts";

export function pageRefusal(error: ProjectRefusal): JsonValue {
    return { project_refusal: { status: error.status, message: error.message } };
}
