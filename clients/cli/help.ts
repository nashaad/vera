import { runtimePath } from "../../src/release/runtime-path.ts";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export interface CliCommandHelp {
    readonly usage: string;
    readonly description: string;
    readonly docs?: string;
}

export const CLI_COMMANDS: readonly CliCommandHelp[] = [
    { usage: "vera [--write-root <dir>] [--read-root <dir>] [--bare|--prompt-only]", docs: "getting-started.md", description: "Start a new agent in the current directory" },
    { usage: "vera -c", docs: "sessions.md", description: "Continue the most recent session" },
    { usage: "vera -p \"prompt\" [flags]", docs: "programmatic-use.md", description: "Run one bounded turn and print the final reply" },
    { usage: "vera ls [--all]", description: "List this workspace's agents, or every one" },
    { usage: "vera cut-short [--json]", docs: "sessions.md", description: "List recently cut-short sessions" },
    { usage: "vera open <task, note or chat id | vera:// link>", docs: "open.md", description: "Open a task, note or chat in the desktop app" },
    { usage: "vera attach <agent-id>", description: "Attach to a live agent" },
    { usage: "vera resume <session-id|path>", docs: "sessions.md", description: "Resume a durable session" },
    { usage: "vera export <session-path> [--format markdown|json] | vera export <name|UUID|path> --last-reply", docs: "programmatic-use.md", description: "Export a conversation or last reply" },
    { usage: "vera import [--all]", description: "List Claude Code and Codex sessions to import" },
    { usage: "vera import <path>", description: "Import a Claude Code or Codex session" },
    { usage: "vera inspect <session-path>", docs: "programmatic-use.md", description: "Inspect the latest model request" },
    { usage: "vera configure", docs: "config-reference.md", description: "Open Vera's config file in your editor" },
    { usage: "vera extension list|install|enable|disable|remove", docs: "extensions.md", description: "Manage home or repo extensions" },
    { usage: "vera plugin list|show|install|enable|disable|remove|migrate", docs: "plugins.md", description: "Manage installed plugins" },
    { usage: "vera abort <agent-id>", description: "Stop a live agent's active turn; the agent stays live and keeps its queued prompts" },
    { usage: "vera close <agent-id>", description: "End a live agent for good: discard its queued prompts and stop its work; the session is kept and can be resumed" },
    { usage: "vera block <agent-id> [--reason <text>]", docs: "sessions.md", description: "Stop a session and every session it started, and keep them from starting turns until unblocked; asks you to confirm" },
    { usage: "vera unblock <agent-id>", docs: "sessions.md", description: "Clear the block on a session and the sessions blocked with it; asks you to confirm" },
    { usage: "vera session start [--workspace DIR] [--model MODEL] [--effort LEVEL] [--name NAME] [--permission-mode MODE] [--agent NAME]", docs: "session-commands.md", description: "Start a session and print its agent id" },
    { usage: "vera session send <agent-id> [TEXT | - | --file PATH]", docs: "session-commands.md", description: "Send a prompt; prints started or queued" },
    { usage: "vera session answer <agent-id> approve|deny|CHOICE [--notes TEXT] [--request ID] | vera session answer <agent-id> --text TEXT [--request ID]", docs: "session-commands.md", description: "Answer the open approval or question" },
    { usage: "vera session interrupt <agent-id> [--queue keep|send|clear]", docs: "session-commands.md", description: "Stop the current turn; the session stays live" },
    { usage: "vera session model <agent-id> [--model MODEL] [--effort LEVEL]", docs: "session-commands.md", description: "Change this session's model or effort from its next turn" },
    { usage: "vera session compact <agent-id>", docs: "session-commands.md", description: "Compact the session's context now and print the result" },
    { usage: "vera session rewind <agent-id> --list | vera session rewind <agent-id> <N|last>", docs: "session-commands.md", description: "List the session's prompts, or remove one prompt and everything after it" },
    { usage: "vera session status <agent-id>", docs: "session-commands.md", description: "Print one line with the session's state" },
    { usage: "vera session wait <agent-id> [--timeout DURATION]", docs: "session-commands.md", description: "Wait until the session is idle, asks for an answer, or closes" },
    { usage: "vera session list [--workspace DIR]", docs: "session-commands.md", description: "List live sessions: id, state, workspace, name" },
    { usage: "vera doctor", docs: "runtime-and-worktrees.md", description: "Check the resident host, Vera process health, leftover tmux sockets, and providers; stops leftovers after asking; does not stop SDK instances or live tmux servers" },
    { usage: "vera doctor --yes", description: "Stop leftovers without asking first; does not stop SDK instances or live tmux servers" },
    { usage: "vera doctor --config [--yes]", description: "Check only Vera's config file; with --yes, set aside what it fails on after saving a backup, without asking" },
    { usage: "vera doctor --check-providers", description: "Also contact each provider endpoint to test reachability and credentials" },
    { usage: "vera prune", docs: "runtime-and-worktrees.md", description: "List this home's Vera processes and stop them one at a time" },
    { usage: "vera models refresh", docs: "models.md", description: "Fetch each provider's model list now; a running host adopts it without restart" },
    { usage: "vera library list", docs: "models.md", description: "List the models you keep" },
    { usage: "vera library add <provider/model> [--verify]", description: "Add a model to your library" },
    { usage: "vera library remove <name|id>", description: "Remove a model from your library" },
    { usage: "vera rules which <path>", docs: "rules.md", description: "Show which home and repo rules apply when that file is read" },
    { usage: "vera arc task|todo|project|epic list|show|new|edit|done|archive", docs: "arc.md", description: "Manage Arc records" },
    { usage: "vera arc epic unarchive <epic>", docs: "arc.md", description: "Unarchive an epic" },
    { usage: "vera arc task publish|start|review|done|fail REF", docs: "arc.md", description: "Transition a task" },
    { usage: "vera arc task release|block|unblock|breakdown REF", docs: "arc.md", description: "Transition a task" },
    { usage: "vera arc task ready|sessions|comment|dependency|dependent|history ...", docs: "arc.md", description: "List ready tasks, sessions and task entries" },
    { usage: "vera arc health [--json]", docs: "arc.md", description: "Report warnings and links in the recorded tasks" },
    { usage: "vera arc health assess [--notes ID,ID...] [--json]", docs: "arc.md", description: "Assess open tasks with the default model and save the report" },
    { usage: "vera arc health report [--json]", docs: "arc.md", description: "Show the last saved assessment" },
    { usage: "vera arc health snooze KEY [--until DATE]", docs: "arc.md", description: "Hide a warning until a date or until restored" },
    { usage: "vera arc health restore KEY", docs: "arc.md", description: "Show a snoozed warning again" },
    { usage: "vera arc queue list [--project NAME] [--limit N] [--cursor CURSOR]", docs: "arc.md", description: "List queued tasks" },
    { usage: "vera arc queue add|remove REF", docs: "arc.md", description: "Add or remove a queued task" },
    { usage: "vera arc queue move REF up|down [--project NAME]", docs: "arc.md", description: "Move a queued task" },
    { usage: "vera arc task|todo|project count --group-by GROUP [filters]", docs: "arc.md", description: "Count tasks, todos or projects" },
    { usage: "vera arc project|epic progress REF...", docs: "arc.md", description: "Show project or epic progress" },
    { usage: "vera arc event list [filters]", docs: "arc.md", description: "List events" },
    { usage: "vera arc filter list|show|new|edit|delete|run ...", docs: "arc.md", description: "Manage saved filters" },
    { usage: "vera arc wait [filters]", docs: "arc.md", description: "Wait for an event" },
    { usage: "vera arc import <file>", docs: "arc.md", description: "Import an Arc export or an Arc database" },
    { usage: "vera arc export <file>", docs: "arc.md", description: "Export the Arc store as JSON Lines" },
    { usage: "vera arc status", docs: "arc.md", description: "Show the Arc store status" },
    { usage: "vera arc place", docs: "arc.md", description: "Show the Arc account and place" },
    { usage: "vera arc place set <name>", docs: "arc.md", description: "Set the Arc place on an empty store" },
    { usage: "vera schedule add ID --cron EXPR --to ID --text TEXT [--timezone TZ]", description: "Create a cron schedule" },
    { usage: "vera schedule list", description: "List schedules" },
    { usage: "vera schedule show ID", description: "Inspect a schedule and its runs" },
    { usage: "vera schedule pause|resume|remove|run ID", description: "Control or trigger a schedule" },
    { usage: "vera rollback [--prefix DIR]", description: "Restore the pinned known-good release; does not pack, use Git, or use the network. --prefix is a test prefix. The daily prefix is $HOME/.local" },
    { usage: "vera update [VERSION] [--check|--download-only] [--json]", docs: "installed-command.md", description: "Install the newest release, or the named version; --check reports the running and newest versions without installing; --download-only stages the release and its desktop package without switching; --json prints one JSON object per line for a client" },
    { usage: "vera migrate-home [--rollback]", docs: "config-reference.md", description: "Lift the default profile to the Vera home root; other profiles stay in a sibling backup. --rollback restores that backup" },
    { usage: "vera host stop [-y|--yes] [--force]", docs: "runtime-and-worktrees.md", description: "Stop the resident host after its running turns end; --force cuts them now" },
    { usage: "vera boot [--json]", docs: "runtime-and-worktrees.md", description: "Run the startup check, repair what it finds and start the host; --json prints one line per check for a GUI" },
    { usage: "vera host reset [-y|--yes]", docs: "runtime-and-worktrees.md", description: "Back up this home's runtime records, stop its Vera processes and clear stale sockets; the next vera starts a fresh host" },
    { usage: "vera host supervise [off|status]", description: "Let launchd restart the resident host when it dies, so schedules keep running with nobody at the keyboard" },
    { usage: "vera login", description: "Sign in to a Vera account (not available yet)" },
    { usage: "vera stdio [--workspace DIR] [--permission-mode MODE] [--lifetime ephemeral|durable] [--startup-profile MODE] [--write-root DIR]... [--read-root DIR]... [--agent NAME] [--model NAME] [--effort LEVEL] [--unattended] [--answer-timeout SECONDS] [--turn-deadline SECONDS] [--max-tool-calls N] [--max-spend USD] [--home DIR]", docs: "programmatic-use.md", description: "Create an agent and bridge it as NDJSON" },
    { usage: "vera stdio --attach <agent-id> [--home DIR]", description: "Bridge a live agent as NDJSON" },
    { usage: "vera stdio --resume <session-id|path> [--home DIR]", description: "Resume and bridge a session as NDJSON" },
] as const;

// Resolves to the repo's docs/ in a checkout and to the bundled docs/ in a release.
export const DOCS_DIR = runtimePath(fileURLToPath(new URL("../../docs/", import.meta.url)), "docs");

const OPTIONS: readonly [string, string][] = [
    ["-h, --help", "Show this help, or one command's help after the command"],
    ["-y, --yes", "Skip host stop or busy-host restart confirmation"],
    ["-v, --version", "Show the product version and build ID"],
];

const PROMPT_FLAGS: readonly [string, string][] = [
    ["--bare", "Skip model extensions, repo guidance, memory, and the post-compaction todo"],
    ["--prompt-only", "Send only Vera's identity prompt and user message; offer no tools"],
    ["--permission-mode <mode>", "Run under a named permission mode"],
    ["--model <name|id>", "Run on one model in your library, by name or provider/model"],
    ["--effort <level>", ""],
    ["--session <file>", "Write a durable session at this path; vera resume FILE continues it"],
];

// A usage longer than this puts its description on the next line.
const MAX_LEFT_COLUMN = 32;
const MIN_TEXT_WIDTH = 24;

export function renderCliHelp(columns: number = 80): string {
    const commands = CLI_COMMANDS.map((command): [string, string] => [command.usage, command.description]);
    return "Vera agent\n\nUsage:\n"
        + renderRows(commands, columns)
        + "\nOptions:\n"
        + renderRows(OPTIONS, columns)
        + "\nFlags for -p:\n"
        + renderRows(PROMPT_FLAGS, columns)
        + `\nDocs: ${join(DOCS_DIR, "index.md")}\n`;
}

function renderRows(rows: readonly (readonly [string, string])[], columns: number): string {
    const fitting = rows.map(([left]) => left.length).filter((length) => length <= MAX_LEFT_COLUMN);
    const leftWidth = fitting.length > 0 ? Math.max(...fitting) : 0;
    let textIndent = 2 + leftWidth + 2;
    if (columns - textIndent < MIN_TEXT_WIDTH) textIndent = 6;
    const textWidth = Math.max(columns - textIndent, MIN_TEXT_WIDTH);
    const pad = " ".repeat(textIndent);
    const lines: string[] = [];
    for (const [left, text] of rows) {
        if (text.length === 0) {
            lines.push(`  ${left}`);
            continue;
        }
        const wrapped = wrapWords(text, textWidth);
        const sameLine = left.length <= leftWidth && textIndent === 2 + leftWidth + 2;
        if (sameLine) {
            lines.push(`  ${left.padEnd(leftWidth)}  ${wrapped[0]}`);
        } else {
            const leftLines = wrapWords(left, Math.max(columns - 4, MIN_TEXT_WIDTH));
            lines.push(`  ${leftLines[0]}`);
            for (const line of leftLines.slice(1)) lines.push(`    ${line}`);
            lines.push(pad + wrapped[0]);
        }
        for (const line of wrapped.slice(1)) lines.push(pad + line);
    }
    return lines.join("\n") + "\n";
}

function wrapWords(text: string, width: number): string[] {
    const lines: string[] = [];
    let current = "";
    for (const word of text.split(" ")) {
        if (current.length > 0 && current.length + 1 + word.length > width) {
            lines.push(current);
            current = word;
        } else {
            current = current.length > 0 ? `${current} ${word}` : word;
        }
    }
    lines.push(current);
    return lines;
}

/** The word after `vera` in a usage row, or undefined for the bare and flag-only rows. */
export function cliCommandName(command: CliCommandHelp): string | undefined {
    const word = command.usage.split(" ")[1];
    return word !== undefined && /^[a-z][a-z-]*$/.test(word) ? word : undefined;
}

export function renderCommandHelp(name: string, columns: number = 80): string | undefined {
    const rows = CLI_COMMANDS.filter((command) => cliCommandName(command) === name);
    if (rows.length === 0) return undefined;
    const usage = renderRows(rows.map((command): [string, string] => [command.usage, command.description]), columns);
    const docs = rows.find((command) => command.docs !== undefined)?.docs ?? "index.md";
    return `Usage:\n${usage}\nDocs: ${join(DOCS_DIR, docs)}\n`;
}

export function renderHelpRedirect(command: string | undefined): string {
    if (command !== undefined && renderCommandHelp(command) !== undefined) {
        return `Help is a flag. Run 'vera ${command} --help'.\n`;
    }
    return "Help is a flag. Run 'vera --help' for every command, or 'vera <command> --help' for one.\n";
}

export function renderCliUsage(): string {
    return "Run 'vera --help' to see available commands.\n";
}
