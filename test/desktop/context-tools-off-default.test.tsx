import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";

import type { OpenToolGroup } from "../../clients/ui/src/views/useOpenToolGroup.ts";
import { ContextToolsSection } from "../../clients/ui/src/views/ContextToolsSection.tsx";

interface Group {
    readonly key: string;
    readonly kind: "core" | "mcp";
    readonly name: string;
    readonly start: number;
    readonly always: number;
    readonly estimatedTokens: number;
    readonly off: readonly { readonly reason: string; readonly count: number; readonly agents?: readonly string[] }[];
}

const ALWAYS: Group = { key: "arc", kind: "core", name: "Arc", start: 0, always: 1, estimatedTokens: 120, off: [] };
const SHIPS_OFF: Group = { key: "notes", kind: "mcp", name: "Notes", start: 1, always: 0, estimatedTokens: 0, off: [{ reason: "ships_off", count: 3 }] };
const AGENT_LIMITED: Group = { key: "web", kind: "mcp", name: "Web", start: 1, always: 0, estimatedTokens: 0, off: [{ reason: "not_in_agent_list", count: 1, agents: ["reviewer"] }] };

const TOOLS: OpenToolGroup = { open: undefined, tools: [], status: "idle", toggle: () => undefined };

test("the Off group follows the groups until the user chooses", async () => {
    const window = new Window();
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window,
        document: window.document,
        navigator: window.navigator,
        HTMLElement: window.HTMLElement,
        Node: window.Node,
        Event: window.Event,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const root = createRoot(container as unknown as HTMLElement);
    const render = async (groups: readonly Group[]): Promise<void> => {
        await act(async () => { root.render(<ContextToolsSection groups={groups as never} omitted={0} tools={TOOLS} />); });
    };
    const offButton = (): HTMLButtonElement => {
        const found = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.includes("Off"));
        if (found === undefined) throw new Error("No Off button");
        return found;
    };

    await render([ALWAYS, SHIPS_OFF]);
    expect(offButton().getAttribute("aria-expanded")).toBe("false");

    await render([ALWAYS, AGENT_LIMITED]);
    expect(offButton().getAttribute("aria-expanded")).toBe("true");

    await act(async () => { offButton().click(); });
    expect(offButton().getAttribute("aria-expanded")).toBe("false");

    await render([ALWAYS, AGENT_LIMITED, SHIPS_OFF]);
    expect(offButton().getAttribute("aria-expanded")).toBe("false");

    await act(async () => root.unmount());
    await window.happyDOM.close();
    for (const [key, descriptor] of saved) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
    }
});
