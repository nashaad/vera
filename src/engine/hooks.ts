import type {
    SessionStartHook,
    SessionStartHookPayload,
    SessionStartHookResult,
    HookToolCall,
    HookToolResult,
    PostToolUseHook,
    PostToolUseHookPayload,
    PostToolUseHookResult,
    PreToolUseHook,
    PreToolUseHookPayload,
    PreToolUseHookResult,
    BlockHookResult,
    PreTurnHook,
    PreTurnHookPayload,
    PreTurnHookResult,
    SubagentFinishedHook,
    SubagentFinishedHookPayload,
    TurnEndingHook,
    TurnEndingHookPayload,
    TurnEndingHookResult,
} from "../sdk/hooks.ts";
import { isHookDisplay, MAX_HOOK_DISPLAY_CHARS } from "../model/types.ts";
import { getHookDeadlinePolicy } from "./hook-deadline.ts";

export const MAX_SESSION_START_CONTEXT_BYTES = 128 * 1024;
export const MAX_HOOK_CONTEXT_BYTES = MAX_SESSION_START_CONTEXT_BYTES;

export interface SessionStartContribution {
    readonly index: number;
    readonly context: string;
}

export interface SessionStartHookFailure {
    readonly sessionId: string;
    readonly reason: SessionStartHookPayload["reason"];
    readonly index: number;
    readonly error: string;
}

export interface HookCallOptions {
    readonly timeoutMs: number;
    readonly signal?: AbortSignal;
}

interface HookFailureCallOptions extends HookCallOptions {
    readonly onFailure?: (error: string) => void;
}

export interface PreToolUseOutcome {
    readonly toolCall: HookToolCall;
    readonly result: PreToolUseHookResult;
}

/** Text a hook asked to add to the session, with the extension that asked when known. */
export interface HookContext {
    readonly source?: string;
    readonly context: string;
    readonly display?: string;
}

export interface PreTurnOutcome {
    readonly payload: PreTurnHookPayload;
    readonly result: PreTurnHookResult;
    readonly contexts: readonly HookContext[];
}

export interface TurnEndingOutcome {
    /** The first `continue` in the chain. Later handlers do not run. */
    readonly continuation?: HookContext;
}

interface SourcedHook<Hook> {
    readonly run: Hook;
    readonly source?: string;
}

export class ToolHooks {
    private readonly preToolUse: PreToolUseHook[] = [];
    private readonly postToolUse: PostToolUseHook[] = [];
    private readonly preTurn: SourcedHook<PreTurnHook>[] = [];
    private readonly sessionStart: SessionStartHook[] = [];
    private readonly turnEnding: SourcedHook<TurnEndingHook>[] = [];
    private readonly subagentFinished: SubagentFinishedHook[] = [];

    constructor(
        private readonly onSessionStartFailure?: (failure: SessionStartHookFailure) => void,
    ) {}

    registerSessionStart(hook: SessionStartHook): () => void {
        this.sessionStart.push(hook);
        return () => removeHook(this.sessionStart, hook);
    }

    async runSessionStart(
        payload: SessionStartHookPayload,
        options: HookCallOptions,
    ): Promise<readonly SessionStartContribution[]> {
        const contributions: SessionStartContribution[] = [];
        for (const [index, hook] of [...this.sessionStart].entries()) {
            try {
                const deadline = hookDeadline(options.timeoutMs);
                const result = await callHook(
                    async () => cloneHookData(await hook(cloneHookData(payload))),
                    options.timeoutMs,
                    options.timeoutMs,
                    payload.type,
                );
                assertSessionStartHookResult(result);
                remainingTime(deadline, options.timeoutMs, payload.type);
                if (result.power === "mutate" && result.context.length > 0) {
                    contributions.push({ index: index + 1, context: result.context });
                }
            } catch (error) {
                console.warn(`session_start hook ${index + 1} failed: ${String(error)}`);
                try {
                    this.onSessionStartFailure?.({
                        sessionId: payload.sessionId,
                        reason: payload.reason,
                        index: index + 1,
                        error: String(error),
                    });
                } catch {}
            }
        }
        return contributions;
    }

    registerPreToolUse(hook: PreToolUseHook): () => void {
        this.preToolUse.push(hook);
        return () => removeHook(this.preToolUse, hook);
    }

    registerPostToolUse(hook: PostToolUseHook): () => void {
        this.postToolUse.push(hook);
        return () => removeHook(this.postToolUse, hook);
    }

    /** `source` names the extension in the transcript row for any context it adds. */
    registerPreTurn(hook: PreTurnHook, source?: string): () => void {
        const entry = source === undefined ? { run: hook } : { run: hook, source };
        this.preTurn.push(entry);
        return () => removeHook(this.preTurn, entry);
    }

    /** `source` names the extension in the transcript row when it continues a turn. */
    registerTurnEnding(hook: TurnEndingHook, source?: string): () => void {
        const entry = source === undefined ? { run: hook } : { run: hook, source };
        this.turnEnding.push(entry);
        return () => removeHook(this.turnEnding, entry);
    }

    registerSubagentFinished(hook: SubagentFinishedHook): () => void {
        this.subagentFinished.push(hook);
        return () => removeHook(this.subagentFinished, hook);
    }

    /** Fire and forget: a slow or failing observer never holds up the parent. */
    notifySubagentFinished(payload: SubagentFinishedHookPayload): void {
        for (const hook of [...this.subagentFinished]) {
            void Promise.resolve()
                .then(() => hook(cloneHookData(payload)))
                .catch((error: unknown) => {
                    console.warn(`subagent_finished hook failed: ${String(error)}`);
                });
        }
    }

    async runPreToolUse(
        payload: PreToolUseHookPayload,
        options: HookFailureCallOptions,
    ): Promise<PreToolUseOutcome> {
        const deadline = hookDeadline(options.timeoutMs);
        let currentPayload = cloneHookData(payload);
        let currentResult: PreToolUseHookResult = { power: "observe" };
        if (this.preToolUse.length === 0) remainingTime(deadline, options.timeoutMs, payload.type);
        for (let index = 0; index < this.preToolUse.length; index += 1) {
            const hook = this.preToolUse[index]!;
            let started = false;
            let result: PreToolUseHookResult;
            try {
                result = await callHook(
                    async () => {
                        started = true;
                        return cloneHookData(await hook(cloneHookData(currentPayload)));
                    },
                    remainingTime(deadline, options.timeoutMs, payload.type),
                    options.timeoutMs,
                    payload.type,
                    options.signal,
                );
                assertPreToolUseHookResult(result);
                remainingTime(deadline, options.timeoutMs, payload.type);
            } catch (error) {
                const remaining = this.preToolUse.slice(index);
                const expired = deadlineFailure(error, deadline, options.timeoutMs, payload.type, remaining);
                if (expired === undefined) throw error;
                const block = resolveHookDeadline(remaining, started, options.timeoutMs, expired);
                options.onFailure?.(expired.message);
                return { toolCall: currentPayload.toolCall, result: block ?? currentResult };
            }
            if (result.power === "mutate") {
                currentPayload = {
                    ...currentPayload,
                    toolCall: {
                        ...currentPayload.toolCall,
                        input: cloneHookData(result.input),
                    },
                };
                currentResult = {
                    power: "mutate",
                    input: cloneHookData(result.input),
                };
                continue;
            }
            if (result.power === "block" || result.power === "replace") {
                return {
                    toolCall: currentPayload.toolCall,
                    result,
                };
            }
        }
        return {
            toolCall: currentPayload.toolCall,
            result: currentResult,
        };
    }

    async runPostToolUse(
        payload: PostToolUseHookPayload,
        options: HookCallOptions,
    ): Promise<HookToolResult> {
        const deadline = hookDeadline(options.timeoutMs);
        let currentPayload = cloneHookData(payload);
        remainingTime(deadline, options.timeoutMs, payload.type);
        for (const hook of this.postToolUse) {
            const result: PostToolUseHookResult = await callHook(
                async () => cloneHookData(
                    await hook(cloneHookData(currentPayload)),
                ),
                remainingTime(deadline, options.timeoutMs, payload.type),
                options.timeoutMs,
                payload.type,
                options.signal,
            );
            assertPostToolUseHookResult(result);
            remainingTime(deadline, options.timeoutMs, payload.type);
            if (result.power === "mutate") {
                if (Object.hasOwn(result.patch, "exitCode")) {
                    throw new Error("post_tool_use cannot patch exitCode");
                }
                currentPayload = {
                    ...currentPayload,
                    result: {
                        ...currentPayload.result,
                        ...(result.patch.content === undefined
                            ? {}
                            : { content: cloneHookData(result.patch.content) }),
                        ...(result.patch.isError === undefined
                            ? {}
                            : { isError: result.patch.isError }),
                        ...(currentPayload.result.exitCode === undefined
                            ? {}
                            : { exitCode: currentPayload.result.exitCode }),
                    },
                };
            }
        }
        return currentPayload.result;
    }

    async runPreTurn(
        payload: PreTurnHookPayload,
        options: HookFailureCallOptions,
    ): Promise<PreTurnOutcome> {
        const deadline = hookDeadline(options.timeoutMs);
        let currentPayload = cloneHookData(payload);
        let currentResult: PreTurnHookResult = { power: "observe" };
        const contexts: HookContext[] = [];
        const hooks = [...this.preTurn];
        if (hooks.length === 0) remainingTime(deadline, options.timeoutMs, payload.type);
        for (let index = 0; index < hooks.length; index += 1) {
            const hook = hooks[index]!;
            let started = false;
            let result: PreTurnHookResult;
            try {
                result = await callHook(
                    async () => {
                        started = true;
                        return cloneHookData(await hook.run(cloneHookData(currentPayload)));
                    },
                    remainingTime(deadline, options.timeoutMs, payload.type),
                    options.timeoutMs,
                    payload.type,
                    options.signal,
                );
                assertPreTurnHookResult(result);
                remainingTime(deadline, options.timeoutMs, payload.type);
            } catch (error) {
                const remaining = hooks.slice(index).map((entry) => entry.run);
                const expired = deadlineFailure(error, deadline, options.timeoutMs, payload.type, remaining);
                if (expired === undefined) throw error;
                const block = resolveHookDeadline(remaining, started, options.timeoutMs, expired);
                options.onFailure?.(expired.message);
                return { payload: currentPayload, result: block ?? currentResult, contexts: block ? [] : contexts };
            }
            if (result.power === "mutate") {
                if (result.context !== undefined && result.context.length > 0) {
                    contexts.push(hookContext(hook.source, result.context, result.display));
                }
                currentPayload = applyPreTurnMutate(currentPayload, result);
                currentResult = {
                    power: "mutate",
                    ...(result.tools === undefined
                        ? {}
                        : { tools: [...result.tools] }),
                    ...(result.model === undefined ? {} : { model: result.model }),
                    ...(result.reasoningEffort === undefined
                        ? {}
                        : { reasoningEffort: result.reasoningEffort }),
                };
                continue;
            }
            if (result.power === "block") {
                return {
                    payload: currentPayload,
                    result,
                    contexts: [],
                };
            }
        }
        return {
            payload: currentPayload,
            result: currentResult,
            contexts,
        };
    }

    async runTurnEnding(
        payload: TurnEndingHookPayload,
        options: HookCallOptions,
    ): Promise<TurnEndingOutcome> {
        const deadline = hookDeadline(options.timeoutMs);
        for (const hook of [...this.turnEnding]) {
            const result = await callHook(
                async () => cloneHookData(await hook.run(cloneHookData(payload))),
                remainingTime(deadline, options.timeoutMs, payload.type),
                options.timeoutMs,
                payload.type,
                options.signal,
            );
            assertTurnEndingHookResult(result);
            remainingTime(deadline, options.timeoutMs, payload.type);
            if (result.power === "continue") {
                return {
                    continuation: hookContext(hook.source, result.context, result.display),
                };
            }
        }
        return {};
    }
}

function applyPreTurnMutate(
    payload: PreTurnHookPayload,
    result: Extract<PreTurnHookResult, { power: "mutate" }>,
): PreTurnHookPayload {
    const tools = result.tools === undefined
        ? payload.tools
        : restrictOfferedToolNames(payload.tools, result.tools);
    return {
        ...payload,
        tools,
        ...(result.model === undefined ? {} : { model: result.model }),
        ...(result.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: result.reasoningEffort }),
    };
}

export function restrictOfferedToolNames(
    offered: readonly string[],
    requested: readonly string[],
): readonly string[] {
    if (requested.length === 0) {
        return [];
    }
    const allowed = new Set(offered);
    const kept = requested.filter((name) => allowed.has(name));
    if (kept.length === 0) {
        return offered;
    }
    if (kept.includes("bash") && offered.includes("process")) {
        return kept.includes("process") ? kept : [...kept, "process"];
    }
    return kept;
}

function assertSessionStartHookResult(
    result: unknown,
): asserts result is SessionStartHookResult {
    assertHookResultObject(result, "session_start");
    if (result.power === "observe") return;
    if (result.power !== "mutate") {
        throw new Error(`session_start returned unsupported power: ${String(result.power)}`);
    }
    if (typeof result.context !== "string") {
        throw new Error("session_start mutate context must be a string");
    }
    if (Buffer.byteLength(result.context, "utf8") > MAX_SESSION_START_CONTEXT_BYTES) {
        throw new Error("session_start context exceeds 128 KiB");
    }
}

function assertPreToolUseHookResult(
    result: unknown,
): asserts result is PreToolUseHookResult {
    assertHookResultObject(result, "pre_tool_use");
    if (result.power === "observe") {
        return;
    }
    if (result.power === "mutate") {
        assertPlainObject(result.input, "pre_tool_use mutate input");
        return;
    }
    if (result.power === "block") {
        if (typeof result.reason !== "string" || result.reason.length === 0) {
            throw new Error("pre_tool_use block reason must be a non-empty string");
        }
        return;
    }
    if (result.power === "replace") {
        assertToolResultValue(result.result, "pre_tool_use replacement");
        return;
    }
    throw new Error(`pre_tool_use returned unsupported power: ${String(result.power)}`);
}

function assertPostToolUseHookResult(
    result: unknown,
): asserts result is PostToolUseHookResult {
    assertHookResultObject(result, "post_tool_use");
    if (result.power === "observe") {
        return;
    }
    if (result.power !== "mutate") {
        throw new Error(`post_tool_use returned unsupported power: ${String(result.power)}`);
    }
    assertPlainObject(result.patch, "post_tool_use mutate patch");
    if (result.patch.content !== undefined) {
        assertTextContent(result.patch.content, "post_tool_use mutate patch content");
    }
    if (
        result.patch.isError !== undefined
        && typeof result.patch.isError !== "boolean"
    ) {
        throw new Error("post_tool_use mutate patch isError must be a boolean");
    }
}

function assertPreTurnHookResult(
    result: unknown,
): asserts result is PreTurnHookResult {
    assertHookResultObject(result, "pre_turn");
    if (result.power === "observe") {
        return;
    }
    if (result.power === "block") {
        if (typeof result.reason !== "string" || result.reason.length === 0) {
            throw new Error("pre_turn block reason must be a non-empty string");
        }
        return;
    }
    if (result.power !== "mutate") {
        throw new Error(`pre_turn returned unsupported power: ${String(result.power)}`);
    }
    if (result.tools !== undefined) {
        if (
            !Array.isArray(result.tools)
            || result.tools.some((name) => typeof name !== "string" || name.length === 0)
        ) {
            throw new Error("pre_turn mutate tools must be an array of non-empty strings");
        }
    }
    if (result.model !== undefined) {
        if (typeof result.model !== "string" || result.model.length === 0) {
            throw new Error("pre_turn mutate model must be a non-empty string");
        }
    }
    if (result.reasoningEffort !== undefined) {
        if (
            typeof result.reasoningEffort !== "string"
            || result.reasoningEffort.length === 0
        ) {
            throw new Error(
                "pre_turn mutate reasoningEffort must be a non-empty string",
            );
        }
    }
    if (result.context !== undefined) {
        assertHookContext(result.context, "pre_turn");
    }
    assertHookDisplay(result.display, "pre_turn");
}

function assertTurnEndingHookResult(
    result: unknown,
): asserts result is TurnEndingHookResult {
    assertHookResultObject(result, "turn_ending");
    if (result.power === "observe") {
        return;
    }
    if (result.power !== "continue") {
        throw new Error(`turn_ending returned unsupported power: ${String(result.power)}`);
    }
    assertHookContext(result.context, "turn_ending");
    if (result.context.length === 0) {
        throw new Error("turn_ending continue context must not be empty");
    }
    assertHookDisplay(result.display, "turn_ending");
}

// An empty display means the default row.
function assertHookDisplay(display: unknown, hookType: string): void {
    if (display === undefined || display === "" || isHookDisplay(display)) return;
    throw new Error(
        `${hookType} display must be one line of at most ${MAX_HOOK_DISPLAY_CHARS} characters`,
    );
}

function hookContext(
    source: string | undefined,
    context: string,
    display: string | undefined,
): HookContext {
    return {
        ...(source === undefined ? {} : { source }),
        context,
        ...(display === undefined || display === "" ? {} : { display }),
    };
}

function assertHookContext(context: unknown, hookType: string): asserts context is string {
    if (typeof context !== "string") {
        throw new Error(`${hookType} context must be a string`);
    }
    if (Buffer.byteLength(context, "utf8") > MAX_HOOK_CONTEXT_BYTES) {
        throw new Error(`${hookType} context exceeds 128 KiB`);
    }
}

function assertHookResultObject(
    result: unknown,
    hookType: string,
): asserts result is Record<string, unknown> {
    assertPlainObject(result, `${hookType} result`);
    if (typeof result.power !== "string") {
        throw new Error(`${hookType} result power must be a string`);
    }
}

function assertToolResultValue(value: unknown, label: string): void {
    assertPlainObject(value, label);
    assertTextContent(value.content, `${label} content`);
    if (typeof value.isError !== "boolean") {
        throw new Error(`${label} isError must be a boolean`);
    }
}

function assertTextContent(value: unknown, label: string): void {
    if (!Array.isArray(value)) {
        throw new Error(`${label} must be an array`);
    }
    for (const item of value) {
        assertPlainObject(item, `${label} item`);
        if (item.type !== "text" || typeof item.text !== "string") {
            throw new Error(`${label} items must be text content`);
        }
    }
}

function assertPlainObject(
    value: unknown,
    label: string,
): asserts value is Record<string, unknown> {
    if (
        value === null
        || typeof value !== "object"
        || Array.isArray(value)
        || (Object.getPrototypeOf(value) !== Object.prototype
            && Object.getPrototypeOf(value) !== null)
    ) {
        throw new Error(`${label} must be a plain object`);
    }
}

function removeHook<Hook>(hooks: Hook[], hook: Hook): void {
    const index = hooks.indexOf(hook);
    if (index !== -1) {
        hooks.splice(index, 1);
    }
}

class HookDeadlineError extends Error {}

function deadlineFailure(
    error: unknown,
    deadline: number,
    budgetMs: number,
    phase: string,
    hooks: readonly object[],
): HookDeadlineError | undefined {
    if (error instanceof HookDeadlineError) return error;
    if (performance.now() < deadline || !hooks.some((hook) => getHookDeadlinePolicy(hook) !== undefined)) return undefined;
    return new HookDeadlineError(`${phase} hooks timed out after ${budgetMs}ms`);
}

function resolveHookDeadline(
    hooks: readonly object[],
    started: boolean,
    budgetMs: number,
    error: HookDeadlineError,
): BlockHookResult | undefined {
    const denyIndex = hooks.findIndex((hook) => getHookDeadlinePolicy(hook)?.onFailure === "deny");
    if (denyIndex !== -1) {
        const failure = denyIndex === 0 && started
            ? `timed out after ${budgetMs}ms`
            : "did not run before the hook deadline";
        return { power: "block", reason: getHookDeadlinePolicy(hooks[denyIndex]!)!.blockReason(failure) };
    }
    if (hooks.some((hook) => getHookDeadlinePolicy(hook) === undefined)) throw error;
    return undefined;
}

async function callHook<Result>(
    call: () => Result | Promise<Result>,
    timeoutMs: number,
    budgetMs: number,
    type: string,
    signal?: AbortSignal,
): Promise<Result> {
    signal?.throwIfAborted();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
            reject(new HookDeadlineError(`${type} hooks timed out after ${budgetMs}ms`));
        }, timeoutMs);
    });
    const aborted = new Promise<never>((_resolve, reject) => {
        if (signal === undefined) return;
        onAbort = () => reject(signal.reason);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
    });

    try {
        const result = await Promise.race([
            Promise.resolve().then(() => {
                signal?.throwIfAborted();
                return call();
            }),
            timeout,
            aborted,
        ]);
        signal?.throwIfAborted();
        return result;
    } finally {
        clearTimeout(timer);
        if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    }
}

function hookDeadline(timeoutMs: number): number {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
        throw new Error("Hook timeout must be a positive finite number");
    }
    return performance.now() + timeoutMs;
}

function remainingTime(
    deadline: number,
    budgetMs: number,
    type: string,
): number {
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
        throw new HookDeadlineError(`${type} hooks timed out after ${budgetMs}ms`);
    }
    return remaining;
}

function cloneHookData<Value>(value: Value): Value {
    assertJsonValue(value, "$", new WeakSet());
    return JSON.parse(JSON.stringify(value)) as Value;
}

function assertJsonValue(
    value: unknown,
    path: string,
    ancestors: WeakSet<object>,
): void {
    if (
        value === null
        || typeof value === "string"
        || typeof value === "boolean"
    ) {
        return;
    }
    if (typeof value === "number") {
        if (Number.isFinite(value)) {
            return;
        }
        throw new Error(`Hook data at ${path} must contain a finite number`);
    }
    if (typeof value !== "object") {
        throw new Error(`Hook data at ${path} is not JSON-serializable`);
    }
    if (ancestors.has(value)) {
        throw new Error(`Hook data at ${path} contains a cycle`);
    }

    ancestors.add(value);
    if (Array.isArray(value)) {
        for (const [index, item] of value.entries()) {
            assertJsonValue(item, `${path}[${index}]`, ancestors);
        }
    } else {
        const prototype = Object.getPrototypeOf(value) as unknown;
        if (prototype !== Object.prototype && prototype !== null) {
            throw new Error(`Hook data at ${path} must contain a plain object`);
        }
        if (Object.getOwnPropertySymbols(value).length > 0) {
            throw new Error(`Hook data at ${path} cannot contain symbol keys`);
        }
        for (const [key, item] of Object.entries(value)) {
            assertJsonValue(item, `${path}.${key}`, ancestors);
        }
    }
    ancestors.delete(value);
}
