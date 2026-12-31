import { expect, test } from "bun:test";
import { refreshWorkspaceSidebarRoster } from "../../clients/tui/main/workspace-ops.ts";
import type { TuiRuntime } from "../../clients/tui/main/runtime.ts";

test("sidebar roster changes during a list read share one more read", async () => {
    const reads: Array<(agents: []) => void> = [];
    const rt = {
        shuttingDown: false,
        clientGeneration: 0,
        dependencies: {
            listAgents: () => new Promise<[]>((resolve) => { reads.push(resolve); }),
        },
    } as unknown as TuiRuntime;

    for (let change = 0; change < 5; change += 1) refreshWorkspaceSidebarRoster(rt);
    expect(reads).toHaveLength(1);

    reads[0]?.([]);
    await Bun.sleep(0);
    expect(reads).toHaveLength(2);

    reads[1]?.([]);
    await Bun.sleep(0);
    expect(reads).toHaveLength(2);
});
