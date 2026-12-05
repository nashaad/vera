import type { ContentAreaId } from "../layout/model.ts";
import type { CommandRegistry } from "./registry.ts";

export const CHAT_COMMANDS = {
    help: "chat.help",
} as const;

export interface ChatCommandTarget {
    // Starts a new Help chat in a Chat tab.
    readonly help: (area?: ContentAreaId) => void;
}

export function registerChatCommands(registry: CommandRegistry, target: ChatCommandTarget): () => void {
    return registry.register({ id: CHAT_COMMANDS.help, title: "New Help Chat", run: (args) => {
        const area = typeof args === "object" && args !== null && "area" in args
            && (args.area === "center" || args.area === "rightPane") ? args.area : undefined;
        target.help(area);
    } });
}
