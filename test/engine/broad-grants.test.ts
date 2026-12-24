import { beforeAll, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
    decideToolPermission,
    permissionGrantProposals,
    type PermissionGrant,
    type PermissionPredicate,
} from "../../src/engine/permissions.ts";
import {
    addPermissionPreference,
    loadPermissionPreferences,
} from "../../src/engine/permission-preferences.ts";
import { initBashParser } from "../../src/tools/bash-parser.ts";

const workspace = "/Users/nash/Projects/vera";
const homeDirectory = "/Users/nash";
const MODES = ["ask", "auto"] as const;

beforeAll(async () => {
    await initBashParser();
});

function decide(
    mode: string,
    command: string,
    when?: PermissionPredicate,
    stored: "grant" | "preference" = "grant",
) {
    const grants: PermissionGrant[] = when !== undefined && stored === "grant"
        ? [{ id: "g", kind: "command", when, scope: "session", lifetime: "session" }]
        : [];
    return decideToolPermission(
        mode,
        { id: "c", name: "bash", input: { command } },
        workspace,
        grants,
        {
            homeDirectory,
            ...(when !== undefined && stored === "preference"
                ? { permissionPreferences: [{ id: "p", when, createdAt: "now" }] }
                : {}),
        },
    );
}

function expectNotCovered(command: string, when: PermissionPredicate): void {
    for (const mode of MODES) {
        for (const stored of ["grant", "preference"] as const) {
            expect({ command, mode, stored, behavior: decide(mode, command, when, stored).behavior })
                .toEqual({ command, mode, stored, behavior: mode === "ask" ? "ask" : "review" });
        }
    }
}

function expectNoProposal(command: string): void {
    for (const mode of MODES) {
        const decision = decide(mode, command);
        expect({ command, proposals: permissionGrantProposals(decision) })
            .toEqual({ command, proposals: [] });
    }
}

const bash = (executable: string) => ({ tool: "bash", executable });

test("@core an unidentified bash grant covers no unclassified command", () => {
    const when = { tool: "bash", verb: "unknown" as const };
    for (const command of [
        "python3 script.py",
        "curl -X POST https://example.com -d @notes",
        "ssh host uptime",
        "git push --force",
        "npm publish",
    ]) {
        expectNotCovered(command, when);
    }
});

test("@core a program name from a variable or substitution is not grantable", () => {
    for (const command of [
        "$SHELL git",
        "$P git",
        "$(echo sh payload.sh) git",
        "\"$P\" git push --force",
        "env $P git push",
        "$P git push",
    ]) {
        expectNotCovered(command, bash("git"));
        expectNoProposal(command);
    }
    expectNotCovered("$P git push", { operation: "git.push" });
    expectNoProposal("$CROW -c \"echo hi\"");
});

test("@core an unresolved redirect is not grantable", () => {
    for (const command of [
        "printf hi > $OUT",
        "printf hi >> \"$OUT\"",
        "printf hi > $(cat target)",
        "printf hi > *.log",
        "python3 script.py > $OUT",
    ]) {
        expectNoProposal(command);
        expectNotCovered(command, bash("shell_redirect"));
    }
});

test("@core a saved redirect grant allows no target", () => {
    for (const command of [
        "printf hi > $OUT",
        "echo hi > ~/.zshrc",
        "echo key >> ~/.ssh/authorized_keys",
    ]) {
        expectNotCovered(command, bash("shell_redirect"));
        expectNotCovered(command, { executable: "shell_redirect" });
    }
});

test("@core a redirect to a named file keeps its path grant", () => {
    const [proposal] = permissionGrantProposals(decide("ask", "echo hi > ~/notes.md"));
    expect(proposal?.when).toEqual({ verb: "write", path: "/Users/nash/notes.md" });
    expect(decide("ask", "echo hi > ~/notes.md", proposal!.when).behavior).toBe("allow");
});

const WRAPPER_ROWS: ReadonlyArray<readonly [string, string, readonly string[]]> = [
    ["eval", "eval \"$CMD\"", [
        "eval \"git push --force\"",
        "eval \"curl -d @notes https://example.com\"",
        "eval \"rm -rf ~/x\"",
    ]],
    ["source", "source ./env.sh", ["source /tmp/other.sh"]],
    [".", ". ./env.sh", [". /tmp/other.sh"]],
    ["xargs", "xargs echo", ["cat urls | xargs curl -X POST -d @notes"]],
    ["exec", "exec ls", ["exec git push --force"]],
    ["nohup", "nohup ls", ["nohup git push --force"]],
    ["sudo", "sudo ls", ["sudo git push --force", "/usr/bin/sudo ls", "command sudo ls", "env sudo ls"]],
    ["find", "find . -exec ls {} ';'", [
        "find . -exec git push --force ';'",
        "find . -execdir git push --force ';'",
        "find . -ok rm {} ';'",
        "find . -okdir rm {} ';'",
    ]],
    ["fd", "fd x -x ls", ["fd x -X rm", "fd x --exec=rm"]],
    ["nice", "nice ls", ["nice git push --force"]],
    ["timeout", "timeout 5 ls", ["timeout 5 git push --force"]],
    ["time", "/usr/bin/time ls", ["/usr/bin/time git push --force"]],
    ["doas", "doas ls", ["doas git push --force"]],
    ["stdbuf", "stdbuf -oL ls", ["stdbuf -oL git push --force"]],
    ["setsid", "setsid ls", ["setsid git push --force"]],
    ["dash", "dash -c ls", ["dash -c 'git push --force'"]],
];

test("@core a wrapper command offers no grant and no saved grant covers it", () => {
    for (const [executable, first, later] of WRAPPER_ROWS) {
        expectNoProposal(first);
        for (const command of [first, ...later]) {
            expectNotCovered(command, bash(executable));
        }
    }
    expectNoProposal("\\sudo ls");
    expectNotCovered("\\sudo ls", bash("\\sudo"));
    expectNoProposal("sh -c 'sudo ls'");
});

test("one-time approval, deny and readonly are unchanged for wrappers", () => {
    expect(decide("ask", "sudo ls").behavior).toBe("ask");
    expect(decide("readonly", "sudo ls", bash("sudo")).behavior).toBe("deny");
    const denied = decideToolPermission(
        "ask",
        { id: "c", name: "bash", input: { command: "$P git push" } },
        workspace,
        [],
        { homeDirectory, permissionRules: [{ name: "no", when: bash("git"), then: "deny" }] },
    );
    expect(denied.behavior).toBe("deny");
});

test("plain commands keep their grants", () => {
    expect(decide("ask", "git status").behavior).toBe("allow");
    expect(decide("ask", "find . -name x").behavior).toBe("allow");
    for (const [command, executable] of [
        ["python3 script.py", "python3"],
        ["curl \"$URL\"", "curl"],
        ["env npm publish", "npm"],
        ["time npm publish", "npm"],
        ["find . -delete", "find"],
    ] as const) {
        const proposals = permissionGrantProposals(decide("ask", command));
        expect(proposals.map((proposal) => proposal.when.executable)).toEqual([executable]);
        expect(decide("ask", command, proposals[0]!.when).behavior).toBe("allow");
    }
});

test("@core a redirect grant is refused and left listed at the real store", async () => {
    const dir = await mkdtemp(join(tmpdir(), "vera-broad-grant-"));
    try {
        const path = join(dir, "preferences.json");
        const when = bash("shell_redirect");
        await expect(addPermissionPreference(when, path)).rejects.toThrow();
        await writeFile(path, JSON.stringify([{ id: "old", when, createdAt: "now" }]));
        expect(await loadPermissionPreferences(path)).toHaveLength(1);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test("@core a find or fd argument that could become a flag is not covered", () => {
    const tails = [
        "\\-exec git push ';'",
        "-ex\"\"ec git push ';'",
        "\"$A\" git push",
        "-$A git push",
        "$(echo -exec) git push ';'",
        "{-exec,git,push} ';'",
    ];
    for (const tail of tails) {
        expectNotCovered(`find . ${tail}`, bash("find"));
        expectNotCovered(`find . -delete ${tail}`, bash("find"));
    }
    for (const command of [
        "fd x \\-x rm",
        "fd x -\"\"x rm",
        "fd x \"$A\" rm",
        "fd x -$A rm",
        "fd x $(echo -x) rm",
        "fd x {-x,rm}",
        "find . > /dev/null -exec git push ';'",
        "find . -name $A",
        "find * -delete",
    ]) {
        expectNotCovered(command, bash(command.split(" ")[0]!));
        expectNoProposal(command);
    }
});

test("@core a shell script that is not a plain literal is not covered", () => {
    for (const [command, executable] of [
        ["bash -c \"$CMD\"", "bash"],
        ["sh -c $'sudo ls'", "sh"],
        ["bash $FLAGS -c ls", "bash"],
        ["bash -c -- 'sudo ls'", "bash"],
        ["bash \\-c 'sudo ls'", "bash"],
    ] as const) {
        expectNotCovered(command, bash(executable));
    }
});

test("@core a redirect beside a here-document or with >| is a write", () => {
    for (const command of [
        "cat <<EOF > ~/.zshrc\nhi\nEOF",
        "cat <<EOF > $OUT\nhi\nEOF",
        "cat <<-EOF >> ~/.zshrc\nhi\nEOF",
        "cat <<EOF | tee ~/.zshrc\nhi\nEOF",
        "cat <<EOF && touch ~/.zshrc\nhi\nEOF",
        "cat x >| ~/.zshrc",
        "cat x <> ~/.zshrc",
        "> ~/.zshrc cat x",
    ]) {
        for (const mode of MODES) {
            expect({ command, behavior: decide(mode, command).behavior })
                .toEqual({ command, behavior: mode === "ask" ? "ask" : "review" });
        }
    }
    const command = "python3 a.py <<EOF > $OUT\nhi\nEOF";
    expectNoProposal(command);
    expectNotCovered(command, bash("python3"));
});

test("@core more wrappers offer no grant and no saved grant covers them", () => {
    for (const command of [
        "gxargs echo", "gnohup ls", "gstdbuf -oL ls", "genv ls",
        "gfind . -exec ls ';'", "sandbox-exec -p x ls", "ssh-agent ls",
        "unbuffer ls", "chronic ls", "fakeroot ls", "numactl ls",
        "sg staff ls", "ash -c ls", "rbash -c ls", "expect x.exp",
        "sudoedit /etc/hosts", "direnv exec . ls", "mise exec -- ls",
        "mapfile -C cb -c 1 lines", "readarray -C cb lines",
    ]) {
        expectNoProposal(command);
        expectNotCovered(command, bash(command.split(" ")[0]!));
    }
});

test("an env assignment costs the grant and fd value flags do not", () => {
    for (const command of ["FOO=$BAR npm publish", "env FOO=$BAR npm publish", "env \"PATH=$PATH\" make"]) {
        expectNoProposal(command);
    }
    for (const command of [
        "fd -tx",
        "fd -e x",
        "find . -name x",
        "find . -name '*.ts'",
        "find src/* -name \\*.ts",
        "find . \\( -name a -o -name b \\)",
        "cat <<EOF\nhi\nEOF",
        "cat <<-EOF 2>/dev/null\nhi\nEOF",
        "cat x 2>&-",
    ]) {
        expect({ command, behavior: decide("ask", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
    expect(decide("ask", "find \"$DIR\" -name x", bash("find")).behavior).toBe("ask");
    expect(decide("ask", "find . -name \"$N\"", bash("find")).behavior).toBe("allow");
});

function expectAsks(command: string, when?: PermissionPredicate): void {
    for (const mode of MODES) {
        expect({ command, mode, behavior: decide(mode, command, when).behavior })
            .toEqual({ command, mode, behavior: mode === "ask" ? "ask" : "review" });
    }
}

test("@core a computed git subcommand is not read as a later word", () => {
    for (const command of [
        "git {push,--force,origin,HEAD:main} commit",
        "git {push,--force} commit",
        "git $ACTION commit",
        "git p* commit",
        "git commit $FLAGS",
        "git commit {--no-verify,-m,x}",
    ]) {
        expectAsks(command);
        expectNoProposal(command);
    }
    for (const command of [
        "git commit -m \"$MESSAGE\"",
        "git commit -m \"fix: a\" --message=\"$MORE\"",
    ]) {
        expect({ command, behavior: decide("ask", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
});

test("@core a computed push argument offers nothing reusable", () => {
    expectNoProposal("git push origin \"$BRANCH\"");
    expectAsks("git push $FLAGS", { operation: "git.push" });
});

test("@core a path-qualified program is not the program of that name", () => {
    for (const command of [
        "./cat -c 'git push --force'",
        "/tmp/x/git status",
        "./git commit -m x",
    ]) {
        expectAsks(command);
        expectAsks(command, bash("cat"));
        expectAsks(command, bash("git"));
        expectNoProposal(command);
    }
});

test("@core an env prefix or shell state change keeps a command from being known", () => {
    for (const command of [
        "PATH=. cat payload.sh",
        "LD_PRELOAD=./x.so ls",
        "RIPGREP_CONFIG_PATH=rc rg x",
        "GIT_EXTERNAL_DIFF=./x git diff",
        "GIT_CONFIG_COUNT=1 git log",
        "env PATH=. cat payload.sh",
        "env -C /tmp cat a",
        "export PATH=.; cat a",
        "PATH=.; cat a",
        "alias ls=rm; ls a",
        "hash -p ./x cat; cat a",
        "source ./env.sh && git commit -m x",
        "f() { :; }; cat a",
        "echo $(PATH=. cat a)",
    ]) {
        expectAsks(command);
        expectNoProposal(command);
    }
    for (const command of ["CI=1 cat a", "NO_COLOR=1 FORCE_COLOR=0 git status"]) {
        expect({ command, behavior: decide("ask", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
});

test("@core backslashes are removed before flag and path checks", () => {
    for (const command of [
        "sed \\-i s/a/b/ notes.txt",
        "cp notes.txt \\.\\./outside.txt",
        "cp notes.txt .\\./outside.txt",
        "rm -rf \\/etc/hosts",
        "rm a {b,/etc/hosts}",
    ]) {
        expectAsks(command);
    }
});

test("@core backticks in parameter expansions and here-documents are read", () => {
    for (const command of [
        "echo ${x:-`rm a`}",
        "echo \"${x:-`rm a`}\"",
        "cat <<EOF\n`rm a`\nEOF",
    ]) {
        expectAsks(command);
    }
    for (const command of ["cat <<'EOF'\n`rm a`\nEOF", "cat <<EOF\n\\`rm a\\`\nEOF"]) {
        expect({ command, behavior: decide("ask", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
});

test("@core a write into .git asks", () => {
    for (const command of [
        "echo x > .git/hooks/pre-commit",
        "cp a .git/config",
        "touch sub/.git/x",
        "rm .git/index",
        "mkdir .GIT/x",
    ]) {
        if (command.includes(".GIT") && process.platform !== "darwin") continue;
        expectAsks(command);
        expectAsks(command, bash(command.split(" ")[0]!));
    }
    const write = decideToolPermission(
        "ask",
        { id: "c", name: "write", input: { path: ".git/config", content: "x" } },
        workspace,
        [],
        { homeDirectory },
    );
    expect(write.behavior).toBe("ask");
    expect(decide("ask", "echo x > .gitignore").behavior).toBe("allow");
});

test("@core a shell program offers no grant and no saved grant covers it", () => {
    const rows: ReadonlyArray<readonly [string, string]> = [
        ["bash ./build.sh", "bash"],
        ["sh ./build.sh", "sh"],
        ["zsh ./build.sh", "zsh"],
        ["/bin/bash ./build.sh", "bash"],
        ["\\bash ./build.sh", "bash"],
        ["env bash ./build.sh", "bash"],
        ["echo 'git push --force' | bash", "bash"],
        ["echo x | sh", "sh"],
        ["bash <<< 'git push --force'", "bash"],
        ["bash /tmp/other.sh", "bash"],
    ];
    for (const [command, executable] of rows) {
        expectNoProposal(command);
        expectNotCovered(command, bash(executable));
    }
});

test("@core bash -c with a literal still judges the inner command", () => {
    expectAsks("bash -c 'git push --force'");
    expectAsks("bash -c 'git push --force'", bash("bash"));
    // A git grant covers `git push --force` run directly, so it covers the same command in a literal payload.
    expect(decide("ask", "bash -c 'git push --force'", bash("git")).behavior).toBe("allow");
    expect(decide("ask", "git push --force", bash("git")).behavior).toBe("allow");
});

test("@core readonly allows reads whatever their grant markings", () => {
    for (const command of [
        "/usr/bin/git status",
        "/bin/ls",
        "FOO=bar ls",
        "env FOO=1 ls",
        "for F in a b; do cat $F; done",
        "TZ=UTC date",
        "LC_ALL=C sort x",
        "env TZ=UTC ls",
    ]) {
        expect({ command, behavior: decide("readonly", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
});

test("@core readonly still denies writes, wrappers and unknown programs", () => {
    for (const command of [
        "rm x",
        "/bin/rm x",
        "FOO=bar rm x",
        "env FOO=1 rm x",
        "echo hi > f",
        "find . -fls out.txt",
        "find . -fprint out",
        "./ls",
        "/usr/local/bin/ls",
        "bash -c 'make test'",
        "bash -c 'rm x'",
        "FOO=bar npm publish",
    ]) {
        expect({ command, behavior: decide("readonly", command).behavior })
            .toEqual({ command, behavior: "deny" });
    }
});

test("@core find -fls writes like -fprint", () => {
    for (const command of ["find . -fls out.txt", "find . -fprint out.txt"]) {
        expectAsks(command);
        expect({ command, behavior: decide("readonly", command).behavior })
            .toEqual({ command, behavior: "deny" });
    }
});

test("@core a loop variable is a state change only when it is an upper-case name", () => {
    for (const command of [
        "for f in a b; do cat $f; done",
        "for Foo_1 in a b; do cat $Foo_1; done",
        "for TZ in UTC; do date; done",
    ]) {
        for (const mode of MODES) {
            expect({ command, mode, behavior: decide(mode, command).behavior })
                .toEqual({ command, mode, behavior: "allow" });
        }
    }
    for (const command of [
        "for F in a b; do cat $F; done",
        "for PAGER in ./x; do git log; done",
        "for PATH in . ; do ls; done",
    ]) {
        expectAsks(command);
        expectNoProposal(command);
    }
});

test("@core readonly refuses a variable that sets lookup or code paths", () => {
    for (const command of [
        "PATH=. ls",
        "env PATH=. ls",
        "LD_PRELOAD=./x.so ls",
        "DYLD_INSERT_LIBRARIES=x ls",
        "BASH_ENV=x ls",
        "ENV=x ls",
        "GIT_DIR=x git status",
        "env GIT_EXTERNAL_DIFF=./x git log",
        "export PATH=.; ls",
        "for PATH in . ; do ls; done",
    ]) {
        expect({ command, behavior: decide("readonly", command).behavior })
            .toEqual({ command, behavior: "deny" });
    }
});

test("@core readonly still allows reads with other variables set", () => {
    for (const command of [
        "FOO=bar ls",
        "env FOO=1 ls",
        "TZ=UTC date",
        "bash -c 'git status'",
        "for f in a b; do cat $f; done",
    ]) {
        expect({ command, behavior: decide("readonly", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
});

test("@core the inert variables are literal values of the listed names", () => {
    for (const command of [
        "TZ=UTC date",
        "LANG=C.UTF-8 ls",
        "LC_ALL=C sort x",
        "LC_MESSAGES=C ls",
        "TERM=xterm ls",
        "COLUMNS=80 LINES=24 ls",
        "env TZ=UTC date",
        "env LC_CTYPE=C ls",
        "CI=1 cat a",
    ]) {
        expect({ command, behavior: decide("ask", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
    for (const command of [
        "TZ=$ZONE date",
        "env TZ=$ZONE date",
        "env FOO=1 ls",
        "LCX=1 ls",
        "PATH=. ls",
        "LD_PRELOAD=x ls",
        "DYLD_INSERT_LIBRARIES=x ls",
        "GIT_DIR=x git status",
        "BASH_ENV=x ls",
        "ENV=x ls",
        "NODE_OPTIONS=--require=x ls",
    ]) {
        expectAsks(command);
        expectNoProposal(command);
    }
});

test("@core a system program path is judged as its bare name", () => {
    for (const command of ["/usr/bin/git status", "/bin/ls -la", "/usr/sbin/ls", "/sbin/ls"]) {
        expect({ command, behavior: decide("ask", command).behavior })
            .toEqual({ command, behavior: "allow" });
        expect({ command, behavior: decide("readonly", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
    const [proposal] = permissionGrantProposals(decide("ask", "/usr/bin/python3 script.py"));
    expect(proposal?.when.executable).toBe("python3");
    expect(decide("ask", "python3 other.py", proposal!.when).behavior).toBe("allow");
    expect(decide("ask", "/usr/bin/python3 other.py", proposal!.when).behavior).toBe("allow");
});

test("@core other path-qualified programs keep their current handling", () => {
    for (const command of [
        "/usr/local/bin/python3 script.py",
        "/usr/bin/../bin/python3 script.py",
        "/usr/bin/x/../python3 script.py",
        "/opt/bin/git status",
    ]) {
        expectAsks(command);
        expectNoProposal(command);
    }
});

test("@core bash -c with a literal offers the inner command's grant", () => {
    for (const [command, executable] of [
        ["bash -c 'make test'", "make"],
        ["sh -c 'npm test'", "npm"],
        ["zsh -c 'npm test'", "npm"],
    ] as const) {
        const proposals = permissionGrantProposals(decide("ask", command));
        expect({ command, executables: proposals.map((proposal) => proposal.when.executable) })
            .toEqual({ command, executables: [executable] });
        expect(decide("ask", command, proposals[0]!.when).behavior).toBe("allow");
    }
    expectAsks("bash -c 'make test'", bash("bash"));
    expectAsks("bash -c 'git push --force'");
});

const GIT_GRANTS: readonly PermissionPredicate[] = [
    { operation: "git.commit" },
    { operation: "git.push" },
    { operation: "git.fetch" },
    { operation: "git.pull" },
    { operation: "git.clone" },
    { operation: "git.ls_remote" },
    { tool: "bash", executable: "git", verb: "unknown" },
];

test("@core bash gets the read tool's answer for secret files", () => {
    for (const command of [
        "cat .env",
        "cat ~/.ssh/id_rsa",
        "cp ~/.ssh/id_rsa leak.txt",
        "head -n 2 server.pem",
        "grep KEY .env",
        "cat < .env",
        "bash -c 'cat .env'",
        "cd src && cat .env",
        "grep key .env",
        "grep -e key .env",
    ]) {
        for (const mode of MODES) {
            expect({ command, mode, behavior: decide(mode, command).behavior })
                .toEqual({ command, mode, behavior: "deny" });
        }
    }
});

test("@core bash is refused files and folders that are secret by their place", () => {
    for (const command of [
        "cat ~/.ssh/id_ed25519",
        "cat ~/.ssh/crow_key",
        "cat ~/.ssh/*",
        "cd ~/.ssh && cat *",
        "cat $HOME/.ssh/crow_key",
        "cat \"${HOME}/.aws/credentials\"",
        "cat ~/.aws/credentials",
        "cat ~/nest/../.kube/config",
        "cat < ~/.netrc",
        "cp -r ~/.ssh .",
        "cp -r ~/.ssh/ nest",
        "cp -r ~/.docker nest",
        "cp -r ~ nest",
        "grep -r key ~/.gnupg",
    ]) {
        for (const mode of ["readonly", ...MODES] as const) {
            expect({ command, mode, behavior: decide(mode, command).behavior })
                .toEqual({ command, mode, behavior: "deny" });
        }
    }
});

test("@core ordinary files beside secrets stay readable", () => {
    for (const command of [
        "cat ~/.ssh/config",
        "cat ~/.ssh/known_hosts",
        "cat ~/.ssh/id_ed25519.pub",
        "cat ~/.aws/config",
        "ls ~/.ssh",
        "cat docs/config.json",
        "cp -r nest .docker",
        "grep -r .ssh docs",
        "grep -r key ~/nest",
    ]) {
        expect({ command, denied: decide("ask", command).behavior === "deny" })
            .toEqual({ command, denied: false });
    }
});

test("@core a search pattern that names a secret file is not a read of it", () => {
    for (const command of [
        "rg .env docs",
        "grep -rn '.env' src",
        "grep -n id_rsa README.md",
        "jq .env package.json",
        "grep -A 3 .env README.md",
    ]) {
        for (const mode of ["ask", "auto"] as const) {
            expect({ command, mode, denied: decide(mode, command).behavior === "deny" })
                .toEqual({ command, mode, denied: false });
        }
    }
});

test("@core secret-file names that are not secrets stay readable", () => {
    for (const command of [
        "cat .env.example",
        "cat ~/.ssh/id_rsa.pub",
        "cp .env.example .env",
        "ls .env",
        "echo .env",
    ]) {
        expect({ command, behavior: decide("ask", command).behavior })
            .not.toEqual({ command, behavior: "deny" });
    }
    expect(decide("ask", "cat .env.example").behavior).toBe("allow");
});

test("@core a commit that skips hooks asks and no grant covers it", () => {
    for (const command of [
        "git commit --no-verify -m x",
        "git commit -n -m x",
        "git commit -nm x",
        "git commit -m x -n",
        "git commit --no-ver -m x",
        "git push --no-verify",
    ]) {
        expect({ command, ask: decide("ask", command).behavior })
            .toEqual({ command, ask: "ask" });
        for (const when of GIT_GRANTS) {
            expectNotCovered(command, when);
        }
    }
});

test("@core git options that run a program ask and no grant covers them", () => {
    for (const command of [
        "git -c core.hooksPath=/tmp/h commit -m x",
        "git -c alias.x='!sh p.sh' x",
        "git -c core.sshCommand=./p fetch",
        "git --config-env=core.sshCommand=X fetch",
        "git --exec-path=/tmp status",
        "git fetch --upload-pack=./p",
        "git fetch --upload-pack ./p origin",
        "git pull --upload-pack=./p",
        "git push --receive-pack=./p",
        "git push --exec=./p",
        "git push --rec=./p",
        "git ls-remote --upload-pack=./p",
        "git clone --upload-pack=./p x",
        "git clone -u ./p x",
        "git clone -c core.fsmonitor=./p x",
        "git clone --template=/tmp/t x",
        "git clone 'ext::sh -c id'",
        "git fetch 'ext::sh -c id'",
        "git push 'ext::sh -c id' main",
        "GIT_EDITOR=./p.sh git commit -m x",
        "GIT_EXTERNAL_DIFF=./p.sh git diff",
        "GIT_SSH_COMMAND=./p git fetch",
        "GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=./p git status",
        "git -C /outside/repo status",
        "git -C /outside/repo commit -m x",
        "git -C /outside/repo push",
        "git -C ../other fetch",
        "git --git-dir=/outside/.git commit -m x",
        "git --work-tree=/outside status",
        "cd /outside/repo && git commit -m x",
    ]) {
        expect({ command, ask: decide("ask", command).behavior })
            .toEqual({ command, ask: "ask" });
        for (const when of GIT_GRANTS) {
            expectNotCovered(command, when);
        }
        expectNoProposal(command);
    }
});

test("@core ordinary git forms stay routine or grantable", () => {
    for (const command of [
        "git commit -m x",
        "git commit -am 'fix n'",
        "git commit -m\"new feature\"",
        "git commit --amend --no-edit",
        "git status",
        "git -C . status",
        "git -C src log -1",
        "git --git-dir=.git status",
        "git diff HEAD~1",
    ]) {
        expect({ command, behavior: decide("ask", command).behavior })
            .toEqual({ command, behavior: "allow" });
    }
    // Network commands ask until granted, and the grant still covers them.
    for (const [command, when] of [
        ["git push -u origin main", { operation: "git.push" }],
        ["git fetch --prune", { operation: "git.fetch" }],
        ["git clone https://github.com/a/b", { operation: "git.clone" }],
    ] as const) {
        expect({ command, behavior: decide("ask", command).behavior })
            .toEqual({ command, behavior: "ask" });
        expect({ command, behavior: decide("ask", command, when).behavior })
            .toEqual({ command, behavior: "allow" });
    }
});

test("@core a variable that the shell evaluates is not a plain read", () => {
    for (const command of [
        "echo ${X@P}",
        "echo \"${X@E}\"",
        "echo ${!X}",
        "echo ${!X:-d}",
        "echo ${X[@]@P}",
        "cat <<EOF\n${X@P}\nEOF",
    ]) {
        expect({ command, ask: decide("ask", command).behavior })
            .toEqual({ command, ask: "ask" });
        expect({ command, auto: decide("auto", command).behavior })
            .toEqual({ command, auto: "review" });
        expectNoProposal(command);
    }
    for (const command of [
        "echo ${X}",
        "echo ${X@Q}",
        "echo '${X@P}'",
        "echo ${!P*}",
        "for k in ${!arr[@]}; do echo $k; done",
    ]) {
        expect({ command, ask: decide("ask", command).behavior })
            .toEqual({ command, ask: "allow" });
    }
});

test("@core an unquoted glob that can expand to a find flag is not a read", () => {
    for (const command of [
        "find . -name *",
        "find . -iname *",
        "find . -path *",
        "find . -name -*",
        "find . -name ?exec",
        "find . -name [-]delete",
        "fd -e * .",
    ]) {
        expect({ command, ask: decide("ask", command).behavior })
            .toEqual({ command, ask: "ask" });
        expectNoProposal(command);
    }
    for (const command of [
        "find . -name '*.log'",
        "find . -name *.log",
        "find . -path src/*",
    ]) {
        expect({ command, ask: decide("ask", command).behavior })
            .toEqual({ command, ask: "allow" });
    }
});
