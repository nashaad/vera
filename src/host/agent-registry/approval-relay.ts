import type { InboundCommandRouter } from "../../engine/inbound-command-router.ts";
import type { ToolApprovalUiRequestUpdate } from "../../engine/protocol.ts";
import type { AgentRegistry } from "../agent-registry.ts";

export interface ChildApprovalRelay {
    readonly parentRequestId: string;
    readonly router: InboundCommandRouter;
    readonly request: ToolApprovalUiRequestUpdate["request"];
}

const relays = new WeakMap<AgentRegistry, Map<string, Map<string, Map<string, ChildApprovalRelay>>>>();

export function childApprovalRelay(registry: AgentRegistry, parentId: string, childId: string, requestId: string): ChildApprovalRelay | undefined {
    return relays.get(registry)?.get(parentId)?.get(childId)?.get(requestId);
}

export function registerChildApprovalRelay(registry: AgentRegistry, parentId: string, childId: string, requestId: string, relay: ChildApprovalRelay): () => void {
    let parents = relays.get(registry);
    if (parents === undefined) {
        parents = new Map();
        relays.set(registry, parents);
    }
    let children = parents.get(parentId);
    if (children === undefined) {
        children = new Map();
        parents.set(parentId, children);
    }
    let requests = children.get(childId);
    if (requests === undefined) {
        requests = new Map();
        children.set(childId, requests);
    }
    requests.set(requestId, relay);
    return () => {
        if (requests.get(requestId) !== relay) return;
        requests.delete(requestId);
        if (requests.size === 0) children.delete(childId);
        if (children.size === 0) parents.delete(parentId);
        if (parents.size === 0) relays.delete(registry);
    };
}
