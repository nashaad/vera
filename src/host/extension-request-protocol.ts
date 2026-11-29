import type { JsonValue } from "../sdk/json.ts";

export interface ExtensionRequest {
    readonly type: "extension_request";
    readonly extensionId: string;
    readonly name: string;
    readonly payload: JsonValue;
}

export interface ExtensionCall {
    readonly type: "extension_call";
    readonly credential?: string;
    readonly callerExtensionId: string;
    readonly extensionId: string;
    readonly name: string;
    readonly payload: JsonValue;
}
