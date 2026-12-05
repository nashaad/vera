// The question an approval asks, in words, shared by the desktop and the TUI. It reads only the
// grant predicates the host sends with the request, so both clients say the same thing.

// The predicate fields read here; the full shape is PermissionPredicate in src/engine/permissions.ts.
export interface HeadlineGrant {
    readonly tool?: string;
    readonly verb?: string;
    readonly path?: string;
    readonly operation?: string;
    readonly executable?: string;
}

export interface ApprovalHeadlineInput {
    readonly tool: string;
    readonly input: Readonly<Record<string, unknown>>;
    readonly grants: readonly HeadlineGrant[];
    readonly shell: boolean;
}

export interface ApprovalHeadline {
    readonly question: string;
    // The folder the action lands in, unshortened; each client shortens it for display.
    readonly folder?: string;
    // Whether a non-shell details fold starts open.
    readonly commandOpen: boolean;
}

const VERB_WORDS: Readonly<Record<string, string>> = {
    read: "Read",
    write: "Write",
    delete: "Delete",
};

const OPERATION_QUESTIONS: Readonly<Record<string, string>> = {
    "agent.close": "Close a helper agent?",
    "agent.inbox": "Read a helper agent's messages?",
    "agent.message": "Message a helper agent?",
    "agent.roster": "List the helper agents?",
    "agent.spawn": "Start a helper agent?",
    "desktop.browser.eval": "Run a script in the Browser pane?",
    "git.clone": "Clone a git repository?",
    "git.commit": "Make a git commit?",
    "git.fetch": "Fetch from a git remote?",
    "git.ls_remote": "Read a git remote?",
    "git.pull": "Pull from a git remote?",
    "git.push": "Push to a git remote?",
    "git.remote_update": "Update from git remotes?",
    "memory.write": "Save to memory?",
    "process.kill": "Stop a process?",
    "process.read": "Read a process's output?",
    "web.download": "Download a file from the web?",
    "web.fetch": "Fetch a web page?",
    "web.search": "Search the web?",
};

// Tools whose approval shows one input field in place of the raw arguments, in full.
const DETAIL_FIELDS: Readonly<Record<string, string>> = {
    builtin_browser_eval: "script",
};

export function approvalDetailField(tool: string): string | undefined {
    return DETAIL_FIELDS[tool];
}

const RUN_COMMAND = "Run this command?";

// Undefined when the grants say too little; the client then keeps its own tool title.
export function approvalHeadline(request: ApprovalHeadlineInput): ApprovalHeadline | undefined {
    const grants = request.grants;
    const paths = grants.filter((grant) => grant.path !== undefined && (grant.operation === undefined || grant.tool !== undefined));
    if (paths.length > 0 && paths.length === grants.length) return pathHeadline(paths);
    const operations = grants.filter((grant) => grant.operation !== undefined);
    if (operations.length === 1 && grants.length === 1 && operations[0]!.tool === undefined) {
        return {
            question: operationQuestion(operations[0]!.operation!, request.input),
            commandOpen: approvalDetailField(request.tool) !== undefined,
        };
    }
    if (grants.length === 1 && grants[0]!.executable !== undefined && grants[0]!.verb !== "read"
        && grants[0]!.verb !== "write" && grants[0]!.verb !== "delete") {
        return { question: `Run ${grants[0]!.executable}?`, commandOpen: true };
    }
    return request.shell ? { question: RUN_COMMAND, commandOpen: true } : undefined;
}

function pathHeadline(grants: readonly HeadlineGrant[]): ApprovalHeadline {
    const paths = [...new Set(grants.map((grant) => grant.path!))];
    const verbs = new Set(grants.map((grant) => grant.verb ?? "unknown"));
    const verb = verbs.size === 1 ? VERB_WORDS[[...verbs][0]!] ?? "Change" : "Change";
    const what = paths.length === 1 ? baseName(paths[0]!) : `${paths.length} files`;
    const folder = paths.length === 1 ? parentOf(paths[0]!) : commonParent(paths);
    const question = paths.length === 1 && verbs.size === 1 && verbs.has("write") && folder !== undefined
        ? `Save ${what} in ${baseName(folder)}?`
        : `${verb} ${what}?`;
    return {
        question,
        ...(folder === undefined ? {} : { folder }),
        commandOpen: false,
    };
}

function operationQuestion(operation: string, input: Readonly<Record<string, unknown>>): string {
    if (operation === "git.push") {
        const branch = pushBranch(input);
        if (branch !== undefined) return `Push ${branch}?`;
    }
    if (operation === "web.fetch") {
        const host = hostOf(input.url);
        if (host !== undefined) return `Open ${host}?`;
    }
    return OPERATION_QUESTIONS[operation] ?? `Allow ${operation}?`;
}

function hostOf(value: unknown): string | undefined {
    if (typeof value !== "string") return undefined;
    try {
        const host = new URL(value).host;
        return host.length === 0 ? undefined : host;
    } catch {
        return undefined;
    }
}

function pushBranch(input: Readonly<Record<string, unknown>>): string | undefined {
    if (typeof input.branch === "string" && input.branch.length > 0) {
        return input.branch.startsWith("-") ? undefined : input.branch;
    }
    if (typeof input.command !== "string") return undefined;
    const match = /^\s*git\s+push\s+(?:(?:-u|--set-upstream)\s+)?(?!-)[^\s;&|]+\s+(?!-)([a-zA-Z0-9._/-]+)\s*$/.exec(input.command);
    return match?.[1];
}

function parts(path: string): readonly string[] {
    return path.split(/[\\/]/).filter((part) => part.length > 0);
}

function separatorOf(path: string): string {
    return path.includes("\\") && !path.includes("/") ? "\\" : "/";
}

export function baseName(path: string): string {
    return parts(path).at(-1) ?? path;
}

function joinParts(sample: string, segments: readonly string[]): string | undefined {
    if (segments.length === 0) return undefined;
    const separator = separatorOf(sample);
    const lead = sample.startsWith(separator) ? separator : "";
    return `${lead}${segments.join(separator)}`;
}

function parentOf(path: string): string | undefined {
    return joinParts(path, parts(path).slice(0, -1));
}

function commonParent(paths: readonly string[]): string | undefined {
    const split = paths.map((path) => parts(path).slice(0, -1));
    const first = split[0] ?? [];
    let shared = 0;
    while (shared < first.length && split.every((segments) => segments[shared] === first[shared])) shared += 1;
    return joinParts(paths[0]!, first.slice(0, shared));
}
