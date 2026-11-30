import { expect, test } from "bun:test";
import type { ReactElement } from "react";
import { ProjectPickerView } from "../../clients/ui/src/pages/arc/ProjectPicker.tsx";
import { ProjectPickerController, type ProjectPickerClock } from "../../clients/ui/src/pages/arc/project-picker-controller.ts";
import { ArcRequestBudget } from "../../clients/ui/src/pages/arc/request-budget.ts";
import type { ArcTaskCreateSource } from "../../clients/ui/src/pages/arc/create-source.ts";
import type { DesktopArcResult } from "../../clients/ui/src/protocol/bridge.ts";

async function flush(): Promise<void> {
    for (let i = 0; i < 12; i++) await Promise.resolve();
}

function result(key: number, nextCursor: string | null): DesktopArcResult<"list_projects"> {
    return { ok: true, result: { items: [{ key, name: `Project ${key}` }], nextCursor } } as DesktopArcResult<"list_projects">;
}

class Clock implements ProjectPickerClock {
    callbacks = new Map<number, () => void>();
    next = 0;
    setTimeout(callback: () => void): unknown {
        const id = ++this.next;
        this.callbacks.set(id, callback);
        return id;
    }
    clearTimeout(handle: unknown): void {
        this.callbacks.delete(handle as number);
    }
    fire(): void {
        const callback = this.callbacks.values().next().value;
        this.callbacks.clear();
        callback?.();
    }
}

test("@core pages are bounded and navigation retains at most twenty cursors", async () => {
    const calls: Array<{ limit?: number; cursor?: string | null }> = [];
    const source: Pick<ArcTaskCreateSource, "listProjects"> = {
        listProjects: async (options) => {
            calls.push(options);
            const position = Number(options.cursor ?? 0);
            return result(position + 1, String(position + 1));
        },
    };
    const controller = new ProjectPickerController({ source, budget: new ArcRequestBudget() });
    controller.start();
    await flush();
    for (let i = 0; i < 25; i++) {
        controller.next();
        await flush();
    }
    expect(calls.every((call) => call.limit === 50)).toBe(true);
    expect(controller.getState().backCount).toBe(20);
    expect(controller.getState().projects).toEqual([{ key: 26, name: "Project 26" }]);
    controller.previous();
    await flush();
    expect(calls.at(-1)?.cursor).toBe("24");
    controller.stop();
});

test("@core view preserves an off-page selection and emits project and none", () => {
    const changes: unknown[] = [];
    const view = ProjectPickerView({
        state: { projects: [{ key: 2, name: "Two" }], cursor: "next", nextCursor: null, backCount: 1, loading: false, error: null },
        value: { key: 1, name: "One" },
        onChange: (value) => changes.push(value), onBack: () => {}, onNext: () => {}, onRetry: () => {},
    });
    const label = (view.props as { children: ReactElement[] }).children[0]!;
    const select = (label.props as { children: ReactElement[] }).children[1]!;
    const props = select.props as { value: string; children: ReactElement[]; onChange: (event: unknown) => void };
    expect(props.value).toBe("1");
    expect((props.children[1]!.props as { children: string }).children).toBe("One");
    props.onChange({ target: { value: "2" } });
    props.onChange({ target: { value: "" } });
    expect(changes).toEqual([{ key: 2, name: "Two" }, null]);
});

test("desktop project choices preserve paging and off-page selection", () => {
    const changes: unknown[] = [];
    const view = ProjectPickerView({
        state: { projects: [{ key: 2, name: "Two" }], cursor: "next", nextCursor: "later", backCount: 1, loading: false, error: null },
        value: { key: 1, name: "One" },
        onChange: (value) => changes.push(value), onBack: () => {}, onNext: () => {}, onRetry: () => {}, desktop: true,
    });
    const choice = (view.props as { children: ReactElement[] }).children[1]!;
    const props = choice.props as { value: string; display: string; choices: Array<{ value: string; label: string }>; onChange: (value: string) => void };
    expect(props.value).toBe("1");
    expect(props.display).toBe("One");
    expect(props.choices).toEqual([{ value: "", label: "None" }, { value: "1", label: "One" }, { value: "2", label: "Two" }]);
    props.onChange("2");
    props.onChange("");
    expect(changes).toEqual([{ key: 2, name: "Two" }, null]);
});

test("@core failure and malformed pages are unavailable and retryable", async () => {
    let count = 0;
    const source: Pick<ArcTaskCreateSource, "listProjects"> = {
        listProjects: async () => {
            count++;
            if (count === 1) return { ok: false, code: "transport", message: "offline" };
            if (count === 2) return { ok: true, result: { items: Array(51).fill({ key: 1, name: "x" }), nextCursor: null } } as DesktopArcResult<"list_projects">;
            return result(1, null);
        },
    };
    const controller = new ProjectPickerController({ source, budget: new ArcRequestBudget() });
    controller.start();
    await flush();
    expect(controller.getState().error).not.toBeNull();
    controller.retry();
    await flush();
    expect(controller.getState().error).not.toBeNull();
    controller.retry();
    await flush();
    expect(controller.getState().projects[0]?.key).toBe(1);
    controller.stop();
});

test("@core wait cancellation, timeouts and late replies retain physical leases", async () => {
    const budget = new ArcRequestBudget();
    const leases = Array.from({ length: 7 }, () => budget.tryAcquire()!);
    const clock = new Clock();
    const replies: Array<(value: DesktopArcResult<"list_projects">) => void> = [];
    const source: Pick<ArcTaskCreateSource, "listProjects"> = {
        listProjects: () => new Promise((resolve) => replies.push(resolve)),
    };
    const first = new ProjectPickerController({ source, budget, clock });
    first.start();
    await flush();
    expect(replies.length).toBe(1);
    clock.fire();
    first.retry();
    await flush();
    expect(replies.length).toBe(1);
    first.stop();
    replies[0]!(result(1, null));
    await flush();
    expect(first.getState().projects).toEqual([]);
    expect(replies.length).toBe(1);
    first.start();
    await flush();
    expect(replies.length).toBe(2);
    first.stop();
    expect(clock.callbacks.size).toBe(0);
    replies[1]!(result(2, null));
    await flush();
    for (const lease of leases) lease.release();
});
