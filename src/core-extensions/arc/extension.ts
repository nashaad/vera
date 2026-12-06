import type { VeraExtensionApi } from "../../sdk/extensions.ts";
import { register as list } from "./list.ts";
import { register as get } from "./get.ts";
import { register as comments } from "./comments.ts";
import { register as create } from "./create.ts";
import { register as update } from "./update.ts";
import { register as transition } from "./transition.ts";
import { register as comment } from "./comment.ts";
import { register as record_session } from "./record-session.ts";
import { register as queue } from "./queue.ts";

export type ArcExtensionApi = VeraExtensionApi & {
    arc: {
        execute(name: string, input: Readonly<Record<string, unknown>>, sessionId: string | undefined, signal: AbortSignal): Promise<{ output: string; isError?: boolean }>;
    };
};

export function activate(vera: VeraExtensionApi): void {
    const arc = vera as ArcExtensionApi;
    list(arc);
    get(arc);
    comments(arc);
    create(arc);
    update(arc);
    transition(arc);
    comment(arc);
    record_session(arc);
    queue(arc);
}
