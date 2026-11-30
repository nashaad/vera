import { expect, test } from "bun:test";

test("@core Arc output exits quietly when a reader closes its pipe", async () => {
    const child = Bun.spawn(["bun", "-e", `
        import { handleArcPipeErrors } from "./clients/cli/arc-format.ts";
        handleArcPipeErrors();
        let count = 0;
        const timer = setInterval(() => {
            process.stdout.write("row\\n");
            if (++count === 100) clearInterval(timer);
        }, 5);
    `], { stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader();
    const first = await reader.read();
    expect(first.done).toBe(false);
    await reader.cancel();
    expect(await child.exited).toBe(0);
    expect(await new Response(child.stderr).text()).toBe("");
});
