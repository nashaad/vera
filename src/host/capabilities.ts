export const HOST_CAPABILITY_ARC = "arc.v1";

const MAX_HOST_CAPABILITIES = 64;
const HOST_CAPABILITY_NAME = /^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*\.v[1-9][0-9]*$/;

export const HOST_CAPABILITY_AGENT_BRANCH_OPTIONS = "agent.branch-options.v1";
export const HOST_CAPABILITY_AGENT_BRANCH_INITIAL_MESSAGES =
    "agent.branch-initial-messages.v1";
export const HOST_CAPABILITY_AGENT_BRANCH_COMPACTION_BARRIERS =
    "agent.branch-compaction-barriers.v1";
export const HOST_CAPABILITY_AGENT_ATTACH_RESUME = "agent.attach-resume.v1";
export const HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE =
    "agent.attachment-release.v1";
export const HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT =
    "agent.background-command-count.v1";
export const HOST_CAPABILITY_AGENT_CONTEXT_SYNC = "agent.context-sync.v1";
export const HOST_CAPABILITY_AGENT_CONTEXT_REPORT = "agent.context-report.v1";
export const HOST_CAPABILITY_AGENT_HISTORY_PAGING = "agent.history-paging.v1";
export const HOST_CAPABILITY_AGENT_IMAGE_READ = "agent.image-read.v1";
export const HOST_CAPABILITY_AGENT_OVERVIEW = "agent.overview.v1";
export const HOST_CAPABILITY_AGENT_REASONING_PROGRESS =
    "agent.reasoning-progress.v1";
export const HOST_CAPABILITY_HARNESS_MESSAGES = "harness-messages.v1";
export const HOST_CAPABILITY_PROMPT_QUEUE_RELEASE = "prompt-queue.release.v1";
export const HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW =
    "prompt-queue.withdraw.v1";
export const HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED =
    "prompt-queue.withdraw-correlated.v1";
export const HOST_CAPABILITY_SESSION_SCOPED_STATE = "session-scoped-state.v1";
export const HOST_CAPABILITY_SKILL_COMMANDS = "skills.commands.v1";
export const HOST_CAPABILITY_WORK_INDEX = "work.index.v1";
export const HOST_CAPABILITY_PAGE_SERVER = "page-server.v1";
export const HOST_CAPABILITY_HOME_SNAPSHOT = "home.snapshot.v1";
export const HOST_CAPABILITY_SESSION_IMPORT = "session.import.v1";
export const HOST_CAPABILITY_SESSION_TITLE = "session.title.v1";
export const HOST_CAPABILITY_SESSION_ROUTING = "host.session-routing.v1";
export const HOST_CAPABILITY_MESSAGE_SESSIONS = "host.message-sessions.v2";
export const HOST_CAPABILITY_STOP_WAIT = "host.stop-wait.v1";
export const HOST_CAPABILITY_OPEN_ITEMS = "host.open-items.v1";
export const HOST_CAPABILITY_SOFT_UPDATE = "host.soft-update.v1";
export const HOST_CAPABILITY_RESTART_RECORDS = "host.restart-records.v1";
export const HOST_CAPABILITY_SESSION_MOVE = "session.move.v1";
export const HOST_CAPABILITY_SESSION_SHOW_WINDOW = "session.show-window.v1";
export const HOST_CAPABILITY_PROJECT_SESSIONS = "projects.sessions.v1";
export const HOST_CAPABILITY_PROJECT_CHANGES = "projects.changes.v1";
export const HOST_CAPABILITY_CLIENT_TOOLS = "session.client-tools.v1";
export const HOST_CAPABILITY_SESSION_SHOW_TERMINAL = "session.show-terminal.v1";
export const HOST_CAPABILITY_STORAGE = "storage.manage.v1";
export const HOST_CAPABILITY_AGENT_CREATE_OPTIONS = "agent.create-options.v1";
export const HOST_CAPABILITY_AGENT_SESSION_PATH = "agent.session-path.v1";
export const HOST_CAPABILITY_AGENT_TURN_RESULT = "agent.turn-result.v1";
export const HOST_CAPABILITY_AGENT_TOOL_CALL_IDS = "agent.tool-call-ids.v1";
export const HOST_CAPABILITY_AGENT_TOOL_TRUNCATION = "agent.tool-truncation.v1";
export const HOST_CAPABILITY_AGENT_SUBAGENT_NAME = "agent.subagent-name.v1";
export const HOST_CAPABILITY_SESSION_UNATTENDED = "session.unattended.v1";
export const HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA = "agent.output-schema.v1";
export const HOST_CAPABILITY_SESSION_LIMITS = "session.limits.v1";
export const HOST_CAPABILITY_SESSION_FOLDERS = "session.folders.v1";

export const HOST_CAPABILITIES = [
    HOST_CAPABILITY_AGENT_BRANCH_OPTIONS,
    HOST_CAPABILITY_AGENT_BRANCH_INITIAL_MESSAGES,
    HOST_CAPABILITY_AGENT_BRANCH_COMPACTION_BARRIERS,
    HOST_CAPABILITY_AGENT_ATTACH_RESUME,
    HOST_CAPABILITY_AGENT_ATTACHMENT_RELEASE,
    HOST_CAPABILITY_AGENT_BACKGROUND_COMMAND_COUNT,
    HOST_CAPABILITY_AGENT_CONTEXT_SYNC,
    HOST_CAPABILITY_AGENT_CONTEXT_REPORT,
    HOST_CAPABILITY_AGENT_HISTORY_PAGING,
    HOST_CAPABILITY_AGENT_IMAGE_READ,
    HOST_CAPABILITY_AGENT_OVERVIEW,
    HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
    HOST_CAPABILITY_HARNESS_MESSAGES,
    HOST_CAPABILITY_PROMPT_QUEUE_RELEASE,
    HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW,
    HOST_CAPABILITY_PROMPT_QUEUE_WITHDRAW_CORRELATED,
    HOST_CAPABILITY_SESSION_SCOPED_STATE,
    HOST_CAPABILITY_SKILL_COMMANDS,
    HOST_CAPABILITY_WORK_INDEX,
    HOST_CAPABILITY_PAGE_SERVER,
    HOST_CAPABILITY_HOME_SNAPSHOT,
    HOST_CAPABILITY_SESSION_IMPORT,
    HOST_CAPABILITY_SESSION_TITLE,
    HOST_CAPABILITY_SESSION_ROUTING,
    HOST_CAPABILITY_MESSAGE_SESSIONS,
    HOST_CAPABILITY_STOP_WAIT,
    HOST_CAPABILITY_OPEN_ITEMS,
    HOST_CAPABILITY_SOFT_UPDATE,
    HOST_CAPABILITY_RESTART_RECORDS,
    HOST_CAPABILITY_SESSION_MOVE,
    HOST_CAPABILITY_SESSION_SHOW_WINDOW,
    HOST_CAPABILITY_PROJECT_SESSIONS,
    HOST_CAPABILITY_PROJECT_CHANGES,
    HOST_CAPABILITY_SESSION_SHOW_TERMINAL,
    HOST_CAPABILITY_CLIENT_TOOLS,
    HOST_CAPABILITY_STORAGE,
    HOST_CAPABILITY_AGENT_CREATE_OPTIONS,
    HOST_CAPABILITY_AGENT_SESSION_PATH,
    HOST_CAPABILITY_AGENT_TURN_RESULT,
    HOST_CAPABILITY_AGENT_TOOL_CALL_IDS,
    HOST_CAPABILITY_AGENT_TOOL_TRUNCATION,
    HOST_CAPABILITY_AGENT_SUBAGENT_NAME,
    HOST_CAPABILITY_SESSION_UNATTENDED,
    HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA,
    HOST_CAPABILITY_SESSION_LIMITS,
    HOST_CAPABILITY_SESSION_FOLDERS,
] as const;

/**
 * What a client requests. Attach is pages only, so this includes history paging. A client asks
 * by name for reasoning progress, which replaces reasoning text, for the screen-opening request
 * of the surface it is, and for project session events, so those are not in this list.
 */
const REQUESTED_BY_NAME: readonly string[] = [
    HOST_CAPABILITY_AGENT_REASONING_PROGRESS,
    HOST_CAPABILITY_SESSION_SHOW_WINDOW,
    HOST_CAPABILITY_PROJECT_SESSIONS,
    HOST_CAPABILITY_PROJECT_CHANGES,
    HOST_CAPABILITY_SESSION_SHOW_TERMINAL,
    HOST_CAPABILITY_CLIENT_TOOLS,
    HOST_CAPABILITY_AGENT_CREATE_OPTIONS,
    HOST_CAPABILITY_AGENT_SESSION_PATH,
    HOST_CAPABILITY_AGENT_TURN_RESULT,
    HOST_CAPABILITY_AGENT_TOOL_CALL_IDS,
    HOST_CAPABILITY_AGENT_TOOL_TRUNCATION,
    HOST_CAPABILITY_AGENT_SUBAGENT_NAME,
    HOST_CAPABILITY_SESSION_UNATTENDED,
    HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA,
    HOST_CAPABILITY_SESSION_LIMITS,
];

export const CLIENT_CAPABILITIES: readonly string[] = HOST_CAPABILITIES.filter(
    (capability) => !REQUESTED_BY_NAME.includes(capability),
);

// The headless stdio client asks for these by name; the TUI and desktop do not.
export const STDIO_CAPABILITIES: readonly string[] = [
    ...CLIENT_CAPABILITIES,
    HOST_CAPABILITY_AGENT_CREATE_OPTIONS,
    HOST_CAPABILITY_AGENT_SESSION_PATH,
    HOST_CAPABILITY_AGENT_TURN_RESULT,
    HOST_CAPABILITY_AGENT_TOOL_CALL_IDS,
    HOST_CAPABILITY_AGENT_TOOL_TRUNCATION,
    HOST_CAPABILITY_AGENT_SUBAGENT_NAME,
    HOST_CAPABILITY_SESSION_UNATTENDED,
    HOST_CAPABILITY_AGENT_OUTPUT_SCHEMA,
    HOST_CAPABILITY_SESSION_LIMITS,
];

export function parseHostCapabilities(
    value: unknown,
): readonly string[] | undefined {
    if (!Array.isArray(value) || value.length > MAX_HOST_CAPABILITIES) {
        return undefined;
    }
    const capabilities: string[] = [];
    const seen = new Set<string>();
    for (const capability of value) {
        if (
            typeof capability !== "string"
            || !HOST_CAPABILITY_NAME.test(capability)
            || seen.has(capability)
        ) {
            return undefined;
        }
        seen.add(capability);
        capabilities.push(capability);
    }
    return capabilities;
}

export function negotiateHostCapabilities(
    requested: readonly string[],
    supported: readonly string[],
): readonly string[] {
    const supportedSet = new Set(supported);
    return requested.filter((capability) => supportedSet.has(capability));
}
