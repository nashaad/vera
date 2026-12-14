import { expect, test } from "bun:test";
import { diagnosticFacts, diagnosticsText, type DiagnosticSession } from "../../clients/ui/src/overlays/diagnostics.ts";
import type { RetryState, SessionWatch } from "../../clients/ui/src/session/model.ts";
import type { UiState } from "../../clients/ui/src/state/connection.ts";

const connection: UiState = { phase: "disconnected", failure: "Disconnected" };
const retry: RetryState = { model: "crow-1", nextAttempt: 3, maxAttempts: 7, failureKind: "server", statusCode: 503 };

function session(retryState?: RetryState): DiagnosticSession {
    const watch: SessionWatch = {
        agentId: "crow", phase: "attached", loaded: true, history: [], live: [],
        status: "working", hasOlder: false, loadingOlder: false,
        capabilities: [], queue: [], withdrawals: [], withdrawalNotices: [], images: [], requests: [],
        retry: retryState,
    };
    return { agentId: "crow", title: "Crow", folder: "/crow", chat: false, watch };
}

function modelFacts(retryState?: RetryState) {
    return diagnosticFacts(session(retryState), connection, "darwin").filter((fact) => fact.section === "Model");
}

test("waiting retry shows the attempt, failure and local start time in copied facts", () => {
    const retryAt = Date.now() + 60_000;
    const facts = modelFacts({ ...retry, retryAt });
    expect(facts).toEqual([
        { section: "Model", label: "Request", value: "Retry 3 of 7" },
        { section: "Model", label: "Last failure", value: "503" },
        { section: "Model", label: "Next attempt", value: new Date(retryAt).toLocaleTimeString(undefined, { hour12: false }) },
    ]);
    expect(diagnosticsText(facts)).toContain("Last failure: 503");
});

test("started retry shows an attempt without a future time", () => {
    expect(modelFacts({ ...retry, retryAt: Date.now() - 1_000 })).toEqual([
        { section: "Model", label: "Request", value: "Attempt 3 of 7" },
        { section: "Model", label: "Last failure", value: "503" },
    ]);
});

test("missing or invalid retry time does not invent a next attempt time", () => {
    for (const retryAt of [undefined, NaN]) {
        const facts = modelFacts({ ...retry, retryAt, failureKind: "connection", statusCode: undefined });
        expect(facts.map((fact) => fact.value)).toEqual(["Attempt 3 of 7", "network error"]);
    }
    expect(modelFacts()).toEqual([]);
    expect(diagnosticFacts(undefined, connection, "darwin").every((fact) => fact.section === "Host")).toBe(true);
});
