import { lstatSync, statSync, type Stats } from "node:fs";
import { basename, dirname, join } from "node:path";

import { isInSecretPlace } from "../tools/secret-file-names.ts";
import { canonicalPermissionPath, placeInWorkspace } from "./workspace-scope.ts";

// Flags that change neither what is read nor where it lands. A link flag or
// `-t` is left out on purpose.
const PLAIN_COPY_FLAGS = new Set(["-f", "-i", "-n", "-p", "-v", "--"]);

const CP_PROGRAM = /^(?:\/(?:usr\/)?bin\/)?cp$/;
const MKDIR_PROGRAM = /^(?:\/(?:usr\/)?bin\/)?mkdir$/;

// A word the shell passes on as written: unquoted, or quoted with nothing in it
// that a shell could expand.
const PLAIN_WORD = /[\w@%+=:,./~-]+|'[^'"$`\\*?[{~\n\r]*'|"[^'"$`\\*?[{~\n\r]*"/.source;
const PLAIN_LINE = new RegExp(`^[ \\t]*(?:(?:${PLAIN_WORD})(?:[ \\t]+|$))+$`);
const PLAIN_WORDS = new RegExp(PLAIN_WORD, "g");

// The operands of `cp SOURCE DESTINATION` when that is the whole command, apart
// from `mkdir` commands before it joined by `&&` or a line break. Anything else
// in the script could change what the two names mean by the time cp runs.
export function loneCopy(
    script: string,
): { readonly source: string; readonly destination: string } | undefined {
    const lines = script.trim().split(/[ \t]*&&[ \t\n]*|\n/).filter((line) => line !== "");
    if (!lines.every((line) => PLAIN_LINE.test(line))) {
        return undefined;
    }
    const commands = lines.map((line) =>
        (line.match(PLAIN_WORDS) ?? []).map((word) => word.replace(/^["']|["']$/g, ""))
    );
    const copy = commands.pop();
    return copy !== undefined && commands.every(isPlainMkdir) ? copyOperands(copy) : undefined;
}

function isPlainMkdir([program, ...args]: readonly string[]): boolean {
    return MKDIR_PROGRAM.test(program ?? "")
        && args.every((word) => word === "-p" || !word.startsWith("-"));
}

function copyOperands(
    [program, ...args]: readonly string[],
): { readonly source: string; readonly destination: string } | undefined {
    if (!CP_PROGRAM.test(program ?? "")) {
        return undefined;
    }
    const operands = args.filter((word) => !PLAIN_COPY_FLAGS.has(word));
    const [source, destination] = operands;
    return operands.length === 2
            && operands.every((word) => !word.startsWith("-"))
            && source !== undefined && destination !== undefined
        ? { source, destination }
        : undefined;
}

// True when a source named `.env` of this project stays a `.env` of this project. Each
// `opened` path is where the written one leads once links are followed.
export function keepsProjectEnv(
    source: { readonly written: string; readonly opened: string },
    destination: { readonly word: string; readonly opened: string },
    workspace: string,
): boolean {
    const landing = destination.word.endsWith("/") || statusOf(destination.opened)?.isDirectory()
        ? join(destination.opened, ".env")
        : destination.opened;
    // A source reached through its own link is some other file.
    return source.opened === join(canonicalPermissionPath(dirname(source.written)), ".env")
        && basename(landing) === ".env"
        // cp writes through a link at the destination.
        && !linkAt(landing)
        && inProject(source.opened, workspace)
        && inProject(landing, workspace);
}

// The workspace or another worktree of its repository. Added folders and read
// roots are not part of the project.
function inProject(path: string, workspace: string): boolean {
    const { scope, otherWorktree } = placeInWorkspace(path, canonicalPermissionPath(workspace));
    return !isInSecretPlace(path) && (scope === "workspace" || otherWorktree);
}

function statusOf(path: string): Stats | undefined {
    try {
        return statSync(path);
    } catch {
        return undefined;
    }
}

function linkAt(path: string): boolean {
    try {
        return lstatSync(path).isSymbolicLink();
    } catch {
        return false;
    }
}
