import { expect, test } from "bun:test";

import {
    createEscalatingToolReviewer,
    createRoutedToolReviewer,
    createToolReviewer,
    type ToolReviewFailure,
    type ToolReviewRequest,
} from "../../src/engine/reviewer.ts";
import type { ReviewLogEntry } from "../../src/engine/review-log.ts";
import {
    emptyUsage,
    type AssistantMessage,
    type ModelAdapter,
    type ModelRequest,
    type ModelStream,
} from "../../src/model/types.ts";
import { ModelEventStream } from "../../src/model/stream.ts";
import {
    ProviderFailureError,
    type ProviderFailure,
} from "../../src/model/provider-failure.ts";

const request: ToolReviewRequest = {
    toolCall: {
        id: "call_1",
        name: "bash",
        input: { command: "ls /Users/nash/Projects" },
    },
    workspace: "/Users/nash/Projects/vera",
    reason: "This command may access a path outside the workspace.",
};

const connectionFailure: ProviderFailure = {
    kind: "connection",
    resolution: "retry",
    message: "ECONNRESET: The socket connection was closed unexpectedly",
};

const serverFailure: ProviderFailure = {
    kind: "server",
    resolution: "retry",
    message: "Service unavailable",
    statusCode: 503,
};

const rateLimitFailure: ProviderFailure = {
    kind: "rate_limit",
    resolution: "retry",
    message: "Too many requests",
    statusCode: 429,
};

const authenticationFailure: ProviderFailure = {
    kind: "authentication",
    resolution: "user_action",
    message: "Invalid API key",
    statusCode: 401,
};

const timeoutFailure: ProviderFailure = {
    kind: "timeout",
    resolution: "retry",
    message: "Request timed out",
    statusCode: 408,
};

const connectionFailureFacts: ToolReviewFailure = {
    classifier: "test",
    kind: "connection",
    detail: "ECONNRESET: The socket connection was closed unexpectedly",
};

const rateLimitFailureFacts: ToolReviewFailure = {
    classifier: "test",
    kind: "rate_limit",
    detail: "Too many requests",
};

type Attempt =
    | { readonly kind: "fail"; readonly failure: ProviderFailure }
    | { readonly kind: "throw"; readonly failure: ProviderFailure }
    | { readonly kind: "hang" }
    | { readonly kind: "answer"; readonly text: string };

function assistantText(text: string): AssistantMessage {
    return {
        role: "assistant",
        content: [{ type: "text", text }],
        source: { provider: "faux", api: "scripted", model: "test" },
        usage: emptyUsage(),
        stopReason: "stop",
    };
}

function fail(failure: ProviderFailure): Attempt {
    return { kind: "fail", failure };
}

function answer(): Attempt {
    return {
        kind: "answer",
        text: JSON.stringify({
            risk_level: "low",
            user_authorization: "high",
            outcome: "allow",
            rationale: "Routine listing inside the workspace.",
        }),
    };
}

function highRiskAnswer(): Attempt {
    return {
        kind: "answer",
        text: JSON.stringify({
            risk_level: "high",
            user_authorization: "high",
            outcome: "allow",
            rationale: "Sent to the stronger reviewer.",
        }),
    };
}

function scriptedStream(attempt: Attempt): ModelStream {
    if (attempt.kind === "throw") {
        throw new ProviderFailureError(attempt.failure, undefined);
    }
    const stream = new ModelEventStream();
    stream.push({ type: "start" });
    if (attempt.kind === "fail") {
        stream.push({
            type: "error",
            error: new ProviderFailureError(attempt.failure, undefined),
            message: {
                ...assistantText(""),
                stopReason: "error",
                errorMessage: attempt.failure.message,
            },
        });
    } else if (attempt.kind === "answer") {
        stream.push({ type: "done", message: assistantText(attempt.text) });
    }
    // A hang offers only the start event and never completes.
    return stream;
}

/** Plays each attempt in order and repeats the last one when it runs short. */
class ScriptedAdapter implements ModelAdapter {
    readonly requests: ModelRequest[] = [];

    constructor(
        private readonly attempts: readonly Attempt[],
        private readonly onStream?: (index: number) => void,
    ) {}

    stream(request: ModelRequest): ModelStream {
        const index = this.requests.length;
        this.requests.push(request);
        this.onStream?.(index);
        const attempt = this.attempts[Math.min(index, this.attempts.length - 1)]!;
        return scriptedStream(attempt);
    }
}

/** Scripts one attempt sequence per model. */
class ModelScriptedAdapter implements ModelAdapter {
    readonly requests: ModelRequest[] = [];
    private readonly counts = new Map<string, number>();

    constructor(
        private readonly scripts: Readonly<Record<string, readonly Attempt[]>>,
    ) {}

    stream(request: ModelRequest): ModelStream {
        this.requests.push(request);
        const index = this.counts.get(request.model) ?? 0;
        this.counts.set(request.model, index + 1);
        const attempts = this.scripts[request.model] ?? [answer()];
        return scriptedStream(attempts[Math.min(index, attempts.length - 1)]!);
    }
}

test("@core a dropped connection is retried once and the answer stands", async () => {
    const adapter = new ScriptedAdapter([fail(connectionFailure), answer()]);
    const review = createToolReviewer({
        adapter,
        model: "test",
        retryDelayMs: 0,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("allow");
    expect(decision.model).toEqual({ model: "test" });
    expect(adapter.requests).toHaveLength(2);
    expect(adapter.requests.map((next) => next.model)).toEqual([
        "test",
        "test",
    ]);
});

test("@core a connection failure that repeats fails closed exactly as a single call does", async () => {
    const single = new ScriptedAdapter([fail(connectionFailure)]);
    const singleDecision = await createToolReviewer({
        adapter: single,
        model: "test",
        timeoutMs: 1_000,
        retryDelayMs: 400,
    })(request, new AbortController().signal);

    const twice = new ScriptedAdapter([fail(connectionFailure)]);
    const twiceDecision = await createToolReviewer({
        adapter: twice,
        model: "test",
        retryDelayMs: 0,
    })(request, new AbortController().signal);

    expect(singleDecision.decision).toBe("unavailable");
    expect(singleDecision.failure).toEqual(connectionFailureFacts);
    expect(twiceDecision.failure).toEqual(singleDecision.failure);
    expect(twiceDecision.reason).toEqual(singleDecision.reason);
    expect(single.requests).toHaveLength(1);
    expect(twice.requests).toHaveLength(2);
});

test("@core the failsafe model runs after a retried connection failure", async () => {
    const adapter = new ModelScriptedAdapter({
        primary: [fail(connectionFailure)],
        fallback: [answer()],
    });
    const review = createRoutedToolReviewer(adapter, {
        models: [{ model: "primary" }, { model: "fallback" }],
        retryDelayMs: 0,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("allow");
    expect(adapter.requests.map((next) => next.model)).toEqual([
        "primary",
        "primary",
        "fallback",
    ]);
});

test("@core a provider server error is retried once", async () => {
    const adapter = new ScriptedAdapter([fail(serverFailure), answer()]);
    const review = createToolReviewer({
        adapter,
        model: "test",
        retryDelayMs: 0,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("allow");
    expect(adapter.requests).toHaveLength(2);
});

test.each([
    { name: "rate limit", failure: rateLimitFailure, kind: "rate_limit" },
    {
        name: "authentication",
        failure: authenticationFailure,
        kind: "authentication",
    },
    { name: "timeout", failure: timeoutFailure, kind: "timeout" },
])("@core $name failures are not retried", async ({ failure, kind }) => {
    const adapter = new ScriptedAdapter([fail(failure), answer()]);
    const review = createToolReviewer({
        adapter,
        model: "test",
        retryDelayMs: 0,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("unavailable");
    expect(decision.failure?.kind).toBe(kind);
    expect(adapter.requests).toHaveLength(1);
});

test("@core an unreadable answer is not retried", async () => {
    const adapter = new ScriptedAdapter([
        { kind: "answer", text: "not json at all" },
    ]);
    const review = createToolReviewer({
        adapter,
        model: "test",
        retryDelayMs: 0,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("unavailable");
    expect(decision.failure).toEqual({ classifier: "test", kind: "unreadable" });
    expect(adapter.requests).toHaveLength(1);
});

test("@core cancelling during the retry wait ends cancelled with no second call", async () => {
    const controller = new AbortController();
    const entries: ReviewLogEntry[] = [];
    const adapter = new ScriptedAdapter(
        [fail(connectionFailure), answer()],
        () => setTimeout(() => controller.abort(), 0),
    );
    const review = createToolReviewer({
        adapter,
        model: "test",
        retryDelayMs: 50,
        log: (entry) => entries.push(entry),
    });

    const decision = await review(request, controller.signal);

    expect(decision.decision).toBe("unavailable");
    expect(decision.reason).toContain("cancelled");
    expect(decision.failure).toBeUndefined();
    expect(adapter.requests).toHaveLength(1);
    expect(entries[0]?.outcome).toBe("cancelled");
    expect(entries[0]?.error).toBe(
        "ECONNRESET: The socket connection was closed unexpectedly",
    );
});

test("@core cancelling during the second attempt ends cancelled with two calls", async () => {
    const controller = new AbortController();
    const adapter = new ScriptedAdapter(
        [fail(connectionFailure), answer()],
        (index) => {
            if (index === 1) {
                controller.abort();
            }
        },
    );
    const review = createToolReviewer({
        adapter,
        model: "test",
        retryDelayMs: 0,
    });

    const decision = await review(request, controller.signal);

    expect(decision.decision).toBe("unavailable");
    expect(decision.reason).toContain("cancelled");
    expect(decision.failure).toBeUndefined();
    expect(adapter.requests).toHaveLength(2);
});

test("@core too little time left returns the original failure without waiting", async () => {
    const adapter = new ScriptedAdapter([fail(connectionFailure), answer()]);
    const review = createToolReviewer({
        adapter,
        model: "test",
        timeoutMs: 600,
        retryDelayMs: 100,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("unavailable");
    expect(decision.failure).toEqual(connectionFailureFacts);
    expect(decision.reason).not.toContain("timed out");
    // The delay alone would have fit, so only the budget check stops the retry.
    expect(adapter.requests).toHaveLength(1);
});

test("@core a retry that starts and times out ends as the timeout result", async () => {
    const entries: ReviewLogEntry[] = [];
    const adapter = new ScriptedAdapter([
        fail(connectionFailure),
        { kind: "hang" },
    ]);
    const review = createToolReviewer({
        adapter,
        model: "test",
        timeoutMs: 5_500,
        retryDelayMs: 0,
        log: (entry) => entries.push(entry),
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("unavailable");
    expect(decision.failure).toEqual({
        classifier: "test",
        kind: "timeout",
        timeoutMs: 5_500,
    });
    expect(adapter.requests).toHaveLength(2);
    expect(entries[0]?.error).toContain("(retried once)");
}, 20_000);

test("@core a second failure after a retry is the reported failure", async () => {
    const single = new ScriptedAdapter([fail(rateLimitFailure)]);
    const singleDecision = await createToolReviewer({
        adapter: single,
        model: "test",
        retryDelayMs: 0,
    })(request, new AbortController().signal);

    const retried = new ScriptedAdapter([
        fail(connectionFailure),
        fail(rateLimitFailure),
    ]);
    const retriedDecision = await createToolReviewer({
        adapter: retried,
        model: "test",
        retryDelayMs: 0,
    })(request, new AbortController().signal);

    expect(singleDecision.decision).toBe("unavailable");
    expect(singleDecision.failure).toEqual(rateLimitFailureFacts);
    expect(retriedDecision.failure).toEqual(singleDecision.failure);
    expect(retriedDecision.reason).toEqual(singleDecision.reason);
    expect(single.requests).toHaveLength(1);
    expect(retried.requests).toHaveLength(2);
});

test("@core a retried review records the retry in its log line", async () => {
    const entries: ReviewLogEntry[] = [];
    const adapter = new ScriptedAdapter([fail(connectionFailure), answer()]);
    const review = createToolReviewer({
        adapter,
        model: "test",
        retryDelayMs: 0,
        log: (entry) => entries.push(entry),
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("allow");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.outcome).toBe("decided");
    expect(entries[0]?.error).toBe(
        "ECONNRESET: The socket connection was closed unexpectedly (retried once)",
    );
});

test("@core a thrown provider error is retried once", async () => {
    const adapter = new ScriptedAdapter([
        { kind: "throw", failure: connectionFailure },
        answer(),
    ]);
    const review = createToolReviewer({
        adapter,
        model: "test",
        retryDelayMs: 0,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("allow");
    expect(adapter.requests).toHaveLength(2);
});

test("@core the two-tier reviewer retries the fast tier the same way", async () => {
    const adapter = new ScriptedAdapter([fail(connectionFailure), answer()]);
    const review = createEscalatingToolReviewer(adapter, {
        model: "fast-model",
        escalationModel: "strong-model",
        retryDelayMs: 0,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("allow");
    expect(decision.escalated).toBeUndefined();
    expect(adapter.requests.map((next) => next.model)).toEqual([
        "fast-model",
        "fast-model",
    ]);
});

test("@core the two-tier reviewer retries the strong tier the same way", async () => {
    const adapter = new ModelScriptedAdapter({
        "fast-model": [highRiskAnswer()],
        "strong-model": [fail(connectionFailure), answer()],
    });
    const review = createEscalatingToolReviewer(adapter, {
        model: "fast-model",
        escalationModel: "strong-model",
        retryDelayMs: 0,
    });

    const decision = await review(request, new AbortController().signal);

    expect(decision.decision).toBe("allow");
    expect(decision.escalated).toBe(true);
    expect(adapter.requests.map((next) => next.model)).toEqual([
        "fast-model",
        "strong-model",
        "strong-model",
    ]);
});
