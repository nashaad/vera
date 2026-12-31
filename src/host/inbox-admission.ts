import { resolveHostLoad } from "../airlock/host-loads.ts";
import {
    existsSync,
    mkdirSync,
    renameSync,
    writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join, resolve } from "node:path";

import {
    defaultVeraConfigPath,
    updateVeraConfigDefaults,
    type VeraConfig,
} from "../config.ts";
import { repoVeraConfigPath } from "../repo-paths.ts";
import type { InboxEntry } from "../store/inbox.ts";
import { readRegularFileTextSync } from "../store/regular-file.ts";

export const INBOX_SOURCE_FAMILY_PATTERN = /^[a-z][a-z0-9_-]*$/;

export type InboxAdmissionScope = "user" | "project";

export interface InboxAdmissionPolicyOptions {
    readonly user: readonly string[];
    readonly repoRoot?: string;
    readonly repo?: readonly string[];
    readonly userConfigPath?: string;
    readonly rememberUser?: (sourceFamily: string) => Promise<void>;
    readonly rememberRepo?: (sourceFamily: string, repoRoot: string) => Promise<void>;
    readonly onUserWrite?: () => void;
}

export class InboxAdmissionPolicy {
    private readonly user = new Set<string>();
    private readonly repo = new Set<string>();
    private readonly repoRoot: string | undefined;
    private readonly userConfigPath: string;
    private readonly rememberUser?: (sourceFamily: string) => Promise<void>;
    private readonly rememberRepo?: (sourceFamily: string, repoRoot: string) => Promise<void>;
    private readonly onUserWrite?: () => void;

    constructor(options: InboxAdmissionPolicyOptions) {
        addFamilies(this.user, options.user);
        addFamilies(
            this.repo,
            options.repo
                ?? (options.repoRoot === undefined
                    ? []
                    : loadRepoInboxAdmission(options.repoRoot)),
        );
        this.repoRoot = options.repoRoot;
        this.userConfigPath = options.userConfigPath
            ?? defaultVeraConfigPath();
        this.rememberUser = options.rememberUser;
        this.rememberRepo = options.rememberRepo;
        this.onUserWrite = options.onUserWrite;
    }

    static fromConfig(
        config: Pick<VeraConfig, "inbox">,
        repoRoot?: string,
        userConfigPath?: string,
        rememberUser?: (sourceFamily: string) => Promise<void>,
        onUserWrite?: () => void,
        rememberRepo?: (sourceFamily: string, repoRoot: string) => Promise<void>,
    ): InboxAdmissionPolicy {
        return new InboxAdmissionPolicy({
            user: config.inbox?.admit ?? [],
            ...(repoRoot === undefined ? {} : { repoRoot }),
            ...(userConfigPath === undefined ? {} : { userConfigPath }),
            ...(rememberUser === undefined ? {} : { rememberUser }),
            ...(onUserWrite === undefined ? {} : { onUserWrite }),
            ...(rememberRepo === undefined ? {} : { rememberRepo }),
        });
    }

    allows(sourceFamily: string): boolean {
        this.refreshFromDisk();
        return this.user.has(sourceFamily) || this.repo.has(sourceFamily);
    }

    canRemember(scope: InboxAdmissionScope): boolean {
        return scope === "user" || this.repoRoot !== undefined;
    }

    userFamilies(): readonly string[] {
        this.refreshFromDisk();
        return [...this.user];
    }

    repoFamilies(): readonly string[] {
        this.refreshFromDisk();
        return [...this.repo];
    }

    remember(
        sourceFamily: string,
        scope: InboxAdmissionScope,
    ): Promise<void> {
        assertSourceFamily(sourceFamily);
        if (!this.canRemember(scope)) {
            return Promise.reject(
                new Error("Repo inbox admission is unavailable without a workspace"),
            );
        }
        const path = scope === "user"
            ? this.userConfigPath
            : this.repoRoot === undefined
                ? undefined
                : repoInboxConfigPath(this.repoRoot);
        if (path === undefined) {
            return Promise.reject(
                new Error("Repo inbox admission is unavailable without a workspace"),
            );
        }

        if (scope === "user" && this.rememberUser !== undefined) {
            return this.rememberUser(sourceFamily).then(() => this.refreshFromDisk());
        }
        if (scope === "project" && this.rememberRepo !== undefined && this.repoRoot !== undefined) {
            return this.rememberRepo(sourceFamily, this.repoRoot).then(() => this.refreshFromDisk());
        }

        return enqueueAdmissionWrite(path, () => {
            if (scope === "user") {
                const current = readUserInboxAdmission(this.userConfigPath)
                    ?? [...this.user];
                const next = uniqueFamilies([...current, sourceFamily]);
                updateVeraConfigDefaults({
                    inbox: { admit: next },
                }, { path: this.userConfigPath });
                this.onUserWrite?.();
                replaceSet(this.user, next);
                return;
            }

            const repoRoot = this.repoRoot;
            if (repoRoot === undefined) {
                throw new Error(
                    "Repo inbox admission is unavailable without a workspace",
                );
            }
            const next = writeRepoInboxAdmission(repoRoot, sourceFamily);
            replaceSet(this.repo, next);
        });
    }

    private refreshFromDisk(): void {
        const user = readUserInboxAdmission(this.userConfigPath);
        if (user !== undefined) replaceSet(this.user, user);
        if (this.repoRoot !== undefined) {
            replaceSet(
                this.repo,
                loadRepoInboxAdmission(this.repoRoot),
            );
        }
    }
}

const admissionWriteLocks = new Map<string, Promise<void>>();

function enqueueAdmissionWrite(
    path: string,
    write: () => void,
): Promise<void> {
    const previous = admissionWriteLocks.get(path) ?? Promise.resolve();
    const next = previous.then(write);
    admissionWriteLocks.set(path, next.catch(() => undefined));
    return next;
}

export function inboxSourceFamily(entry: Pick<InboxEntry, "source" | "kind">): string {
    const kindSeparator = entry.kind.indexOf(".");
    if (kindSeparator > 0) {
        return entry.kind.slice(0, kindSeparator);
    }

    const source = entry.source.split("/")[0] ?? entry.source;
    const sourceSeparator = source.lastIndexOf(".");
    return sourceSeparator >= 0
        ? source.slice(sourceSeparator + 1)
        : source;
}

export function parseInboxAdmissionList(
    value: unknown,
): readonly string[] | undefined {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return undefined;
    const families = value.map((item) =>
        typeof item === "string" ? item.trim() : ""
    );
    if (
        families.some((family) => !INBOX_SOURCE_FAMILY_PATTERN.test(family))
        || new Set(families).size !== families.length
    ) {
        return undefined;
    }
    return families;
}

export function repoInboxConfigPath(repoRoot: string): string {
    return repoVeraConfigPath(resolve(repoRoot));
}

export function loadRepoInboxAdmission(
    repoRoot: string,
): readonly string[] {
    const path = repoInboxConfigPath(repoRoot);
    if (!existsSync(path)) return [];
    const allowed = resolveHostLoad(path, repoRoot);
    if ("refusal" in allowed) return [];

    let value: unknown;
    try {
        value = JSON.parse(readRegularFileTextSync(allowed.path));
    } catch {
        return [];
    }
    const raw = asRecord(value);
    const inbox = asRecord(raw?.inbox);
    return parseInboxAdmissionList(inbox?.admit) ?? [];
}

function writeRepoInboxAdmission(
    repoRoot: string,
    sourceFamily: string,
): readonly string[] {
    const path = repoInboxConfigPath(repoRoot);
    // A link to a secret file would otherwise be copied into the workspace.
    const allowed = resolveHostLoad(path, repoRoot);
    if ("refusal" in allowed) throw new Error(allowed.refusal);
    const raw = readJsonRecord(allowed.path);
    const currentInbox = raw.inbox === undefined
        ? {}
        : asRecord(raw.inbox);
    if (currentInbox === undefined) {
        throw new Error(`Repo Vera config at ${path} has invalid inbox config`);
    }
    const current = currentInbox.admit === undefined
        ? []
        : parseInboxAdmissionList(currentInbox.admit);
    if (current === undefined) {
        throw new Error(`Repo Vera config at ${path} has invalid inbox admission`);
    }
    const families = uniqueFamilies([...current, sourceFamily]);
    const next = {
        ...raw,
        inbox: {
            ...currentInbox,
            admit: [...families],
        },
    };
    const directory = dirname(path);
    const temporaryPath = join(directory, `.config-${randomUUID()}.tmp`);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeFileSync(temporaryPath, `${JSON.stringify(next, null, 2)}\n`, {
        mode: 0o600,
    });
    renameSync(temporaryPath, path);
    return families;
}

function readUserInboxAdmission(path: string): readonly string[] | undefined {
    if (!existsSync(path)) return undefined;
    try {
        const raw = JSON.parse(readRegularFileTextSync(path));
        const record = asRecord(raw);
        const inbox = asRecord(record?.inbox);
        return parseInboxAdmissionList(inbox?.admit);
    } catch {
        return undefined;
    }
}

function readJsonRecord(path: string): Record<string, unknown> {
    if (!existsSync(path)) return {};
    let value: unknown;
    try {
        value = JSON.parse(readRegularFileTextSync(path));
    } catch {
        throw new Error(`Repo Vera config at ${path} is not valid JSON`);
    }
    const record = asRecord(value);
    if (record === undefined) {
        throw new Error(`Repo Vera config at ${path} must be an object`);
    }
    return record;
}

function addFamilies(target: Set<string>, families: readonly string[]): void {
    for (const family of families) {
        assertSourceFamily(family);
        target.add(family);
    }
}

function replaceSet(target: Set<string>, values: readonly string[]): void {
    target.clear();
    addFamilies(target, values);
}

function uniqueFamilies(families: readonly string[]): readonly string[] {
    return [...new Set(families)];
}

function assertSourceFamily(value: string): void {
    if (!INBOX_SOURCE_FAMILY_PATTERN.test(value)) {
        throw new Error(`Invalid inbox source family: ${value}`);
    }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object"
        && value !== null
        && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}
