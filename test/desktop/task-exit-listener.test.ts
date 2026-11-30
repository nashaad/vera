import { expect, test } from "bun:test";
import { TaskRunner, type TaskProcess } from "../../clients/desktop/src/tasks/runner.ts";

test("exit listeners wait for actual exit after a reply", async () => {
    let message: ((value: unknown) => void) | undefined;
    let exit: (() => void) | undefined;
    const child: TaskProcess<number> = {
        post: () => {},
        onMessage: (listener) => { message = listener; },
        onExit: (listener) => { exit = listener; },
        kill: () => {},
    };
    let exits = 0;
    const runner = new TaskRunner(() => child, (value) => typeof value === "number" ? value : undefined);
    const reply = runner.run(1, { onExit: () => { exits += 1; } });
    await Promise.resolve();
    message?.({ type: "result", reply: 1 });
    expect(await reply).toBe(1);
    expect(exits).toBe(0);
    exit?.();
    exit?.();
    expect(exits).toBe(1);
});
