import { execFile } from "node:child_process";

import type { ListedAgentsPage } from "../../src/host/agent-list-client.ts";
import type { RegisteredAgentSummary } from "../../src/host/agent-registry.ts";
import type { OpenItemClientOutcome } from "../../src/host/open-item-client.ts";
import { openLink, readOpenTarget, type OpenTarget } from "../../src/open-target.ts";
import { isFullSessionId } from "../../src/session-id.ts";
import { resolveAgentIdentifier, type AgentIdResolution } from "./agent-id.ts";
import { plainField } from "./arc-format.ts";

export const DESKTOP_APP_BUNDLE_ID = "dev.vera.desktop";

const HOST_STOPPED = "The host is not running.";

export const OPEN_USAGE = "Usage: vera open <task, note or chat id | vera:// link>";

export interface OpenCommandDependencies {
    // Finds a host that is already running. It never starts one.
    readonly findHost: () => Promise<{ readonly socket_path: string } | undefined>;
    readonly listChats: (socketPath: string) => Promise<ListedAgentsPage>;
    readonly openItem: (socketPath: string, target: OpenTarget) => Promise<OpenItemClientOutcome>;
    // True when this machine and home can start the installed app with a link.
    readonly canLaunchApp: () => boolean;
    readonly launchApp: (link: string) => Promise<boolean>;
}

interface Writer {
    write(text: string): unknown;
}

export async function runOpenCommand(
    args: readonly string[],
    dependencies: OpenCommandDependencies,
    output: Writer,
    errorOutput: Writer,
): Promise<number> {
    const text = args[0]?.trim();
    if (args.length !== 1 || text === undefined) {
        errorOutput.write(`${OPEN_USAGE}\n`);
        return 1;
    }
    const host = await dependencies.findHost();
    const target = readTypedTarget(text) ?? await findChat(text, host, dependencies, errorOutput);
    if (target === undefined) return 1;
    if (host === undefined) return await startApp(target, HOST_STOPPED, dependencies, output, errorOutput);
    const outcome = await dependencies.openItem(host.socket_path, target);
    switch (outcome.status) {
        case "opened":
            output.write(`Opened ${plainField(target.id)}.\n`);
            return 0;
        case "failed":
            errorOutput.write(`${plainField(outcome.message)}\n`);
            return 1;
        case "no_answer":
            errorOutput.write("Vera did not answer in time.\n");
            return 1;
        case "unsupported":
            errorOutput.write("The running Vera is older than this command. Restart Vera and try again.\n");
            return 1;
        case "no_window":
            return await startApp(target, "No Vera window is open.", dependencies, output, errorOutput);
        case "unreachable":
            return await startApp(target, HOST_STOPPED, dependencies, output, errorOutput);
    }
}

// Letter case is ignored. Ids are lower case, except that a note id is in capitals after its prefix.
function readTypedTarget(text: string): OpenTarget | undefined {
    const lowerCase = text.toLowerCase();
    return readOpenTarget(text)
        ?? readOpenTarget(lowerCase)
        ?? readOpenTarget(lowerCase.replace(/note_(.*)$/, (_match, id: string) => `note_${id.toUpperCase()}`));
}

// Prints the reason and returns undefined when the text names no chat.
async function findChat(
    text: string,
    host: { readonly socket_path: string } | undefined,
    dependencies: OpenCommandDependencies,
    errorOutput: Writer,
): Promise<OpenTarget | undefined> {
    const notFound = `No task, note or chat is called "${plainField(text)}".\n`;
    if (text.toLowerCase().startsWith("vera://")) {
        errorOutput.write(notFound);
        return undefined;
    }
    if (host === undefined) {
        errorOutput.write(`"${plainField(text)}" is not an id, and a chat name can only be looked up while Vera is running.\n`);
        return undefined;
    }
    const listing = await dependencies.listChats(host.socket_path).catch(() => undefined);
    const resolved = listing === undefined ? undefined : resolveChatName(text, listing.agents);
    if (resolved?.status === "ambiguous") {
        errorOutput.write(`Ambiguous chat name ${plainField(text)}: ${resolved.candidates.map((name) => plainField(name)).join(", ")}\n`);
        return undefined;
    }
    const chat = resolved === undefined ? undefined : listing?.agents.find((agent) => agent.id === resolved.id);
    if (chat === undefined || !isFullSessionId(chat.id)) {
        errorOutput.write(notFound);
        return undefined;
    }
    return { kind: "chat", id: chat.id };
}

// An exact match wins; without one, letter case is ignored.
function resolveChatName(text: string, chats: ListedAgentsPage["agents"]): AgentIdResolution {
    const exact = resolveAgentIdentifier(text, chats);
    if (exact.status === "ambiguous" || chats.some((chat) => chat.id === exact.id)) return exact;
    return resolveAgentIdentifier(text.toLowerCase(), chats.map(withLowerCaseNames));
}

function withLowerCaseNames(chat: RegisteredAgentSummary): RegisteredAgentSummary {
    return {
        ...chat,
        ...(chat.name === undefined ? {} : { name: chat.name.toLowerCase() }),
        ...(chat.title === undefined ? {} : { title: chat.title.toLowerCase() }),
    };
}

// `otherwise` is the reason to print when the installed app cannot be started here.
async function startApp(
    target: OpenTarget,
    otherwise: string,
    dependencies: OpenCommandDependencies,
    output: Writer,
    errorOutput: Writer,
): Promise<number> {
    if (dependencies.canLaunchApp() && await dependencies.launchApp(openLink(target))) {
        output.write(`Starting Vera to open ${plainField(target.id)}.\n`);
        return 0;
    }
    errorOutput.write(`${otherwise}\n`);
    return 1;
}

export function launchInstalledApp(link: string): Promise<boolean> {
    return new Promise((resolve) => {
        execFile("open", ["-b", DESKTOP_APP_BUNDLE_ID, link], (error) => resolve(error === null));
    });
}
