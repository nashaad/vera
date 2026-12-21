import { describe, expect, test } from "bun:test";
import { assessmentInstructions } from "../../packages/arc/src/health/prompt.ts";
import { ASSESSMENT_TIMEOUT_MS, AssessmentError, createArcAssessor, type ArcAssessorPorts, type AssessorModel } from "../../src/host/arc-assessor.ts";

const model: AssessorModel = { provider: "acme", model: "fixed-1", reasoningEffort: "low", contextWindow: 128_000 };
const never = (): Promise<never> => new Promise(() => {});

function deferred<T>() {
    return Promise.withResolvers<T>();
}

function portsWith(overrides: Partial<ArcAssessorPorts> = {}): ArcAssessorPorts {
    return {
        defaultModel: () => model,
        call: async () => ({ text: "Ship the parser first." }),
        ...overrides,
    };
}

function signal(): AbortSignal {
    return new AbortController().signal;
}

describe("arc assessor answers", () => {
    test("returns the trimmed answer with the model that wrote it", async () => {
        const assessor = createArcAssessor(portsWith({ call: async () => ({ text: "  Ship the parser first.\n" }) }));
        expect(await assessor.ask("evidence", signal())).toEqual({ answer: "Ship the parser first.", provider: "acme", model: "fixed-1" });
    });

    test("sends the fixed instructions as the system text and the evidence as the message", async () => {
        const seen: unknown[] = [];
        const assessor = createArcAssessor(portsWith({
            call: async (request) => {
                seen.push(request);
                return { text: "ok" };
            },
        }));
        await assessor.ask("the evidence", signal());
        expect(seen).toEqual([{
            provider: "acme", model: "fixed-1", reasoningEffort: "low",
            systemPrompt: assessmentInstructions, evidence: "the evidence",
        }]);
    });

    test("an empty answer fails and the next ask works", async () => {
        const answers = [{ text: "   " }, { text: "Done." }];
        const assessor = createArcAssessor(portsWith({ call: async () => answers.shift()! }));
        await expect(assessor.ask("e", signal())).rejects.toMatchObject({ code: "unavailable", message: "acme/fixed-1 sent an empty answer." });
        expect(await assessor.ask("e", signal())).toMatchObject({ answer: "Done." });
    });
});

describe("arc assessor limits", () => {
    test("without a default model, ask is unavailable and current is null", async () => {
        const assessor = createArcAssessor(portsWith({ defaultModel: () => null }));
        expect(assessor.current()).toBeNull();
        await expect(assessor.ask("e", signal())).rejects.toMatchObject({
            code: "unavailable",
            message: "No default model is set. Choose one in Settings, then assess again.",
        });
    });

    test("current reads the default model at call time", () => {
        let active: AssessorModel | null = null;
        const assessor = createArcAssessor(portsWith({ defaultModel: () => active }));
        expect(assessor.current()).toBeNull();
        active = model;
        expect(assessor.current()).toEqual({ provider: "acme", model: "fixed-1", contextWindow: 128_000 });
    });

    test("a second ask while one runs is a conflict, and the first still answers", async () => {
        const held = deferred<{ text: string }>();
        const assessor = createArcAssessor(portsWith({ call: () => held.promise }));
        const first = assessor.ask("one", signal());
        await expect(assessor.ask("two", signal())).rejects.toMatchObject({
            code: "conflict", message: "An assessment is already running.",
        });
        held.resolve({ text: "first" });
        expect(await first).toMatchObject({ answer: "first" });
    });

    test("a call that never answers stops at the injected limit, and the next ask works", async () => {
        let calls = 0;
        const assessor = createArcAssessor(portsWith({
            timeoutMs: 20,
            call: () => {
                calls += 1;
                return calls === 1 ? never() : Promise.resolve({ text: "Back." });
            },
        }));
        await expect(assessor.ask("e", signal())).rejects.toMatchObject({
            code: "unavailable", message: "acme/fixed-1 did not answer within 10 minutes.",
        });
        expect(await assessor.ask("e", signal())).toMatchObject({ answer: "Back." });
    });

    test("the default limit is ten minutes", () => {
        expect(ASSESSMENT_TIMEOUT_MS).toBe(10 * 60 * 1_000);
    });

    test("an aborted caller stops the call and the next ask works", async () => {
        const seenSignals: AbortSignal[] = [];
        let calls = 0;
        const assessor = createArcAssessor(portsWith({
            call: (_request, callSignal) => {
                seenSignals.push(callSignal);
                calls += 1;
                return calls === 1 ? never() : Promise.resolve({ text: "Again." });
            },
        }));
        const caller = new AbortController();
        const first = assessor.ask("e", caller.signal);
        caller.abort();
        await expect(first).rejects.toBeInstanceOf(AssessmentError);
        expect(seenSignals[0]!.aborted).toBe(true);
        expect(await assessor.ask("e", signal())).toMatchObject({ answer: "Again." });
    });

    test("a signal already aborted stops the call before it waits", async () => {
        const caller = new AbortController();
        caller.abort();
        const assessor = createArcAssessor(portsWith({ call: () => never() }));
        await expect(assessor.ask("e", caller.signal)).rejects.toBeInstanceOf(AssessmentError);
    });
});

describe("arc assessor provider failures", () => {
    test("a provider error is named with its model and cleaned of secrets", async () => {
        const assessor = createArcAssessor(portsWith({
            call: async () => {
                throw new Error("upstream 401: Authorization: Bearer abc123secret sk-abcdefghijklmnop");
            },
        }));
        const error = await assessor.ask("e", signal()).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AssessmentError);
        const message = (error as AssessmentError).message;
        expect(message.startsWith("acme/fixed-1 could not answer: ")).toBe(true);
        expect(message).not.toContain("abc123secret");
        expect(message).not.toContain("sk-abcdefghijklmnop");
    });

    test("a long provider reason is cut to 300 characters", async () => {
        const long = "word ".repeat(200);
        const assessor = createArcAssessor(portsWith({ call: async () => { throw new Error(long); } }));
        const message = (await assessor.ask("e", signal()).catch((caught: unknown) => caught) as AssessmentError).message;
        expect(message).toBe(`acme/fixed-1 could not answer: ${long.slice(0, 300)}`);
    });

    test("a synchronous throw from the call port is a provider failure", async () => {
        const assessor = createArcAssessor(portsWith({ call: () => { throw new Error("no route"); } }));
        await expect(assessor.ask("e", signal())).rejects.toMatchObject({
            code: "unavailable", message: "acme/fixed-1 could not answer: no route",
        });
    });
});
