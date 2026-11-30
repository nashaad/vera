import { expect, test } from "bun:test";
import { Window } from "happy-dom";
import { act, useState } from "react";

import { ArcNewProjectForm } from "../../clients/ui/src/pages/arc/NewProjectForm.tsx";
import { ArcNewTaskForm } from "../../clients/ui/src/pages/arc/NewTaskForm.tsx";
import { ArcRequestBudget } from "../../clients/ui/src/pages/arc/request-budget.ts";
import { ARC_PAGE_MAX_OUTSTANDING } from "../../clients/ui/src/state/frameBudget.ts";

test("queued creates can be cancelled without discarding an in-flight result", async () => {
    const window = new Window({ url: "https://example.test/" });
    const previous = new Map<string, PropertyDescriptor | undefined>();
    const globals: Record<string, unknown> = {
        window, document: window.document, navigator: window.navigator,
        HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event,
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const [key, value] of Object.entries(globals)) {
        previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    const container = window.document.createElement("div");
    window.document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const root = createRoot(container as unknown as HTMLElement);
    try {
        for (const kind of ["task", "project"] as const) {
            const budget = new ArcRequestBudget();
            const held = Array.from({ length: ARC_PAGE_MAX_OUTSTANDING }, () => budget.tryAcquire()!);
            let sent = 0;
            let cancelled = 0;
            let complete: (() => void) | undefined;
            const create = async () => {
                sent++;
                return await new Promise<{ ok: false; code: "unavailable"; message: string }>((resolve) => {
                    complete = () => resolve({ ok: false, code: "unavailable", message: "Unavailable" });
                });
            };
            const taskSource = {
                createTask: create,
                listProjects: async () => ({ ok: true as const, result: { items: [], nextCursor: null } }),
            };
            const projectSource = { createProject: create };
            function Form() {
                const [open, setOpen] = useState(true);
                const cancel = () => { cancelled++; setOpen(false); };
                if (!open) return null;
                return kind === "task"
                    ? <ArcNewTaskForm source={taskSource} budget={budget} onCreated={() => {}} onRefresh={() => {}} onCancel={cancel} />
                    : <ArcNewProjectForm source={projectSource} budget={budget} onCreated={() => {}} onRefresh={() => {}} onCancel={cancel} />;
            }
            await act(async () => { root.render(<Form key={kind} />); });
            const input = container.querySelector(`input[aria-label="${kind === "task" ? "Task title" : "Project name"}"]`) as unknown as HTMLInputElement;
            await act(async () => {
                Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(input, "Chart the shoals");
                input.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
            });
            await act(async () => {
                input.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
            });
            expect(container.textContent).toContain("Creating...");
            expect(container.querySelector('button[type="submit"]')?.hasAttribute("disabled")).toBe(true);
            const button = Array.from(container.querySelectorAll("button")).find((item) => item.textContent?.trim() === "Cancel")!;
            expect(button.disabled).toBe(false);
            await act(async () => {
                button.click();
                held.pop()!.release();
                await Promise.resolve();
            });
            expect(cancelled).toBe(1);
            expect(sent).toBe(0);
            expect(container.querySelector("form")).toBeNull();
            for (const lease of held) lease.release();

            const heldAgain = Array.from({ length: ARC_PAGE_MAX_OUTSTANDING }, () => budget.tryAcquire()!);
            await act(async () => { root.render(<Form key={`sending-${kind}`} />); });
            const nextInput = container.querySelector(`input[aria-label="${kind === "task" ? "Task title" : "Project name"}"]`) as unknown as HTMLInputElement;
            await act(async () => {
                Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!.call(nextInput, "Chart the shoals");
                nextInput.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
            });
            await act(async () => {
                nextInput.closest("form")!.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }) as unknown as Event);
            });
            await act(async () => {
                heldAgain.pop()!.release();
                heldAgain.pop()!.release();
                await Promise.resolve();
                expect(sent).toBe(1);
                const staleCancel = Array.from(container.querySelectorAll("button")).find((item) => item.textContent?.trim() === "Cancel")!;
                staleCancel.click();
            });
            expect(cancelled).toBe(1);
            expect(container.querySelector("form")).not.toBeNull();
            expect(container.querySelector('button[type="submit"]')?.hasAttribute("disabled")).toBe(true);
            expect(Array.from(container.querySelectorAll("button")).find((item) => item.textContent?.trim() === "Cancel")?.disabled).toBe(true);
            await act(async () => { complete!(); });
            expect(container.textContent).toContain("Unavailable");
            for (const lease of heldAgain) lease.release();
        }
    } finally {
        await act(async () => { root.unmount(); });
        await window.happyDOM.close();
        for (const [key, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, key, descriptor);
            else Reflect.deleteProperty(globalThis, key);
        }
    }
});
