import { ProviderFailureError, type ProviderFailure } from "../model/provider-failure.ts";
import type { AssistantMessage, ModelAdapter } from "../model/types.ts";
import { UserFacingError } from "../user-facing-error.ts";

function escapedPattern(values: Iterable<string>): RegExp {
    const escaped = [...values].filter((value) => value.length > 0)
        .sort((left, right) => right.length - left.length)
        .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    return new RegExp(escaped.length > 0 ? escaped.join("|") : "(?!)", "g");
}

interface EndpointPattern {
    substrings: RegExp;
    wholeValues: Set<string>;
}

function endpointPattern(endpoint: string): EndpointPattern {
    const substrings = new Set([endpoint]);
    const wholeValues = new Set<string>();
    const add = (value: string, alwaysSubstring = false): void => {
        const addPart = (part: string): void => {
            if (part.length === 0) return;
            if (alwaysSubstring || part.length >= 8) substrings.add(part);
            else wholeValues.add(part);
        };
        addPart(value);
        try { addPart(decodeURIComponent(value)); } catch {}
    };
    try {
        const url = new URL(endpoint);
        substrings.add(url.href);
        add(url.hostname, true);
        add(url.host, true);
        add(url.username);
        add(url.password, true);
        if (url.username || url.password) {
            const username = decodeURIComponent(url.username);
            const password = decodeURIComponent(url.password);
            add(Buffer.from(`${username}:${password}`).toString("base64"), true);
        }
        for (const segment of url.pathname.split("/")) add(segment);
        for (const value of url.searchParams.values()) {
            add(value);
            add(encodeURIComponent(value));
            add(encodeURIComponent(value).replaceAll("%20", "+"));
        }
        add(url.hash.slice(1));
    } catch {}
    return { substrings: escapedPattern(substrings), wholeValues };
}

const STRUCTURAL_FIELDS = new Set(["type", "kind", "resolution", "stopReason", "outcome"]);

function redactString(value: string, pattern: EndpointPattern): string {
    if (pattern.wholeValues.has(value)) return "[redacted]";
    return value.replace(pattern.substrings, "[redacted]");
}

function redactValue(value: unknown, pattern: EndpointPattern): unknown {
    if (typeof value === "string") return redactString(value, pattern);
    if (value instanceof ProviderFailureError) {
        return new ProviderFailureError(redactValue(value.failure, pattern) as ProviderFailure, undefined);
    }
    if (value instanceof Error) {
        const message = redactValue(value.message, pattern) as string;
        const error = value instanceof UserFacingError ? new UserFacingError(message) : new Error(message);
        error.name = value.name;
        return error;
    }
    if (Array.isArray(value)) return value.map((entry) => redactValue(entry, pattern));
    if (typeof value !== "object" || value === null || Object.getPrototypeOf(value) !== Object.prototype) return value;
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [
        key,
        STRUCTURAL_FIELDS.has(key) ? entry : redactValue(entry, pattern),
    ]));
}

function redactMessage(message: AssistantMessage, pattern: EndpointPattern): AssistantMessage {
    return {
        ...message,
        ...(message.errorMessage === undefined ? {} : {
            errorMessage: redactString(message.errorMessage, pattern),
        }),
        ...(message.modelFailure?.providerMessage === undefined ? {} : {
            modelFailure: {
                ...message.modelFailure,
                providerMessage: redactString(message.modelFailure.providerMessage, pattern),
            },
        }),
        ...(message.classifierFailure?.detail === undefined ? {} : {
            classifierFailure: {
                ...message.classifierFailure,
                detail: redactString(message.classifierFailure.detail, pattern),
            },
        }),
        ...(message.substitutions === undefined ? {} : {
            substitutions: message.substitutions.map((entry) => ({
                ...entry,
                reason: redactString(entry.reason, pattern),
            })),
        }),
    };
}

export function redactEndpoint(value: unknown, endpoint: string): unknown {
    return redactValue(value, endpointPattern(endpoint));
}

export function protectEndpointAdapter(adapter: ModelAdapter, endpoint: string): ModelAdapter {
    const pattern = endpointPattern(endpoint);
    return {
        ...(adapter.supportsImageInput === undefined ? {} : { supportsImageInput: adapter.supportsImageInput }),
        ...(adapter.imageInputSupport === undefined ? {} : { imageInputSupport: (model) => adapter.imageInputSupport!(model) }),
        ...(adapter.supportsImageInputFor === undefined ? {} : { supportsImageInputFor: (provider, model) => adapter.supportsImageInputFor!(provider, model) }),
        stream(request) {
            let source;
            try {
                source = adapter.stream(request);
            } catch (error) {
                throw redactValue(error, pattern);
            }
            return {
                async result() {
                    try {
                        return redactMessage(await source.result(), pattern);
                    } catch (error) {
                        throw redactValue(error, pattern);
                    }
                },
                async *[Symbol.asyncIterator]() {
                    try {
                        for await (const event of source) {
                            if (event.type === "error") {
                                yield {
                                    ...event,
                                    error: redactValue(event.error, pattern) as Error,
                                    message: redactMessage(event.message, pattern),
                                };
                            } else if (event.type === "done") {
                                yield { ...event, message: redactMessage(event.message, pattern) };
                            } else if (event.type === "effort_substituted") {
                                yield { ...event, reason: redactString(event.reason, pattern) };
                            } else {
                                yield event;
                            }
                        }
                    } catch (error) {
                        throw redactValue(error, pattern);
                    }
                },
            };
        },
    };
}
