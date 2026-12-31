/**
 * The two function tools a Slack-started turn may use. They run in this
 * process against the same Arc store the host uses; the model never gets a
 * shell or a Slack tool.
 */

import { join } from "node:path";

import { openHostArcStore } from "../../../src/host/arc-store.ts";
import { veraProfileDirectory } from "../../../src/profile-paths.ts";

async function withStore<T>(
    work: (store: Awaited<ReturnType<typeof openHostArcStore>>["store"]) => T,
): Promise<T> {
    const handle = await openHostArcStore(
        join(veraProfileDirectory(), "runtime", "arc.db"),
    );
    try {
        return work(handle.store);
    } finally {
        handle.close();
    }
}

export async function createTask(input: {
    readonly title: string;
    readonly body?: string;
}): Promise<string> {
    return await withStore((store) => {
        const task = store.createTask({
            title: input.title,
            ...(input.body === undefined ? {} : { body: input.body }),
        });
        return `Created ${task.shortId}: ${task.title}`;
    });
}

export async function readStatus(): Promise<string> {
    return await withStore((store) => {
        const page = store.listTasks({ openOnly: true, limit: 5 });
        if (page.items.length === 0) {
            return "No open tasks.";
        }
        return page.items
            .map((task) => `${task.shortId} ${task.title} (${task.status})`)
            .join("\n");
    });
}
