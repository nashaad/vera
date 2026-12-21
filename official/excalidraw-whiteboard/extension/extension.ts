import { openBoards } from "./board-store";
import { registerWhiteboardTools } from "./tools";
import type { ToolHost } from "./tools";

interface HostApi extends ToolHost {
    readonly storage: { readonly profile: string };
    onDispose(dispose: () => void | Promise<void>): void;
}

export function activate(vera: HostApi): void {
    const { store, service } = openBoards(vera.storage.profile);
    registerWhiteboardTools(vera, service);
    vera.onDispose(() => {
        service.close();
        store.close();
    });
}
