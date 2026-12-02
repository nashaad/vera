export type BackgroundTaskKind = "Shell" | "Test" | "Build" | "Server";

// Classifying reads the start of a command, so a long inline script costs no more than a short one.
const READ_LIMIT = 2_000;

const WRAPPERS = new Set(["bunx", "env", "exec", "nice", "nohup", "npx", "sudo", "time"]);
const PACKAGE_MANAGERS = new Set(["bun", "npm", "pnpm", "yarn"]);
const VALUE_FLAGS = new Set(["--cwd", "--dir", "--filter", "--prefix", "-C", "-F"]);

const PROGRAMS: Readonly<Record<string, BackgroundTaskKind>> = {
    ava: "Test", ctest: "Test", cypress: "Test", jest: "Test", mocha: "Test", nox: "Test", phpunit: "Test",
    pytest: "Test", rspec: "Test", tox: "Test", unittest: "Test", vitest: "Test",
    esbuild: "Build", ninja: "Build", rollup: "Build", tsc: "Build", webpack: "Build", xcodebuild: "Build",
    daphne: "Server", gunicorn: "Server", "http-server": "Server", hypercorn: "Server", "live-server": "Server",
    nodemon: "Server", serve: "Server", uvicorn: "Server", vite: "Server",
};

// The first argument decides for these, such as "cargo test" or "next dev".
const SUBCOMMANDS: Readonly<Record<string, Readonly<Record<string, BackgroundTaskKind>>>> = {
    astro: { build: "Build", dev: "Server", preview: "Server" },
    cargo: { build: "Build", check: "Build", clippy: "Build", nextest: "Test", test: "Test" },
    cmake: { "--build": "Build" },
    deno: { compile: "Build", test: "Test" },
    docker: { build: "Build" },
    expo: { start: "Server" },
    flask: { run: "Server" },
    go: { build: "Build", test: "Test", vet: "Build" },
    gradle: { assemble: "Build", build: "Build", test: "Test" },
    hugo: { server: "Server" },
    jekyll: { build: "Build", serve: "Server" },
    mix: { compile: "Build", test: "Test" },
    mkdocs: { build: "Build", serve: "Server" },
    mvn: { compile: "Build", install: "Build", package: "Build", test: "Test" },
    next: { build: "Build", dev: "Server", start: "Server" },
    ng: { build: "Build", serve: "Server", test: "Test" },
    playwright: { test: "Test" },
    rails: { s: "Server", server: "Server", test: "Test" },
    swift: { build: "Build", test: "Test" },
    vite: { build: "Build" },
    webpack: { serve: "Server" },
};

const SCRIPTS: Readonly<Record<string, BackgroundTaskKind>> = {
    build: "Build", compile: "Build", dev: "Server", preview: "Server", serve: "Server", start: "Server",
    test: "Test", typecheck: "Build",
};

/** A guess from the command text, since the host reports only the command. */
export function backgroundTaskKind(command: string): BackgroundTaskKind {
    for (const words of segments(command.slice(0, READ_LIMIT))) {
        const kind = segmentKind(words);
        if (kind !== "Shell") return kind;
    }
    return "Shell";
}

// Words of each command in a list or pipeline, with quoted text kept inside its word.
function segments(command: string): readonly (readonly string[])[] {
    const found: string[][] = [];
    let words: string[] = [];
    let word = "";
    let quote: string | undefined;
    const endWord = (): void => {
        if (word !== "") words.push(word);
        word = "";
    };
    const endSegment = (): void => {
        endWord();
        if (words.length > 0) found.push(words);
        words = [];
    };
    for (const char of command) {
        if (quote !== undefined) {
            if (char === quote) quote = undefined;
            else word += char;
        } else if (char === "'" || char === "\"") quote = char;
        else if (char === " " || char === "\t") endWord();
        else if (char === ";" || char === "|" || char === "&" || char === "\n") endSegment();
        else word += char;
    }
    endSegment();
    return found;
}

function segmentKind(words: readonly string[]): BackgroundTaskKind {
    let start = 0;
    while (start < words.length) {
        const word = words[start]!;
        const next = words[start + 1];
        if (/^[A-Za-z_]\w*=/.test(word) || WRAPPERS.has(word)) start += 1;
        else if (word === "timeout") start += 2;
        else if ((word === "uv" || word === "poetry") && next === "run") start += 2;
        else break;
    }
    const first = words[start];
    if (first === undefined) return "Shell";
    const program = first.slice(first.lastIndexOf("/") + 1);
    const rest = words.slice(start + 1);
    if (PACKAGE_MANAGERS.has(program)) return packageKind(rest);
    if (/^python[\d.]*$/.test(program)) return pythonKind(rest);
    if (program === "node") return rest.includes("--test") ? "Test" : "Shell";
    if (program === "php") return rest.includes("-S") ? "Server" : "Shell";
    if (program === "make") return makeKind(rest);
    if (program === "docker-compose") return composeKind(rest);
    if (program === "docker" && rest[0] === "compose") return composeKind(rest.slice(1));
    return SUBCOMMANDS[program]?.[rest[0] ?? ""] ?? PROGRAMS[program] ?? "Shell";
}

function packageKind(args: readonly string[]): BackgroundTaskKind {
    const plain: string[] = [];
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index]!;
        if (VALUE_FLAGS.has(arg)) index += 1;
        else if (!arg.startsWith("-")) plain.push(arg);
    }
    const [first, second] = plain;
    if (first === "exec" || first === "dlx" || first === "x") return segmentKind(plain.slice(1));
    const script = first === "run" || first === "run-script" ? second : first === "t" ? "test" : first;
    return script === undefined ? "Shell" : SCRIPTS[script.split(":")[0]!] ?? "Shell";
}

function pythonKind(args: readonly string[]): BackgroundTaskKind {
    if (args[0] === "-m") return args[1] === "http.server" ? "Server" : segmentKind(args.slice(1));
    if (args[0]?.endsWith("manage.py") !== true) return "Shell";
    return args[1] === "runserver" ? "Server" : args[1] === "test" ? "Test" : "Shell";
}

function makeKind(args: readonly string[]): BackgroundTaskKind {
    const target = args.find((arg) => !arg.startsWith("-") && !arg.includes("="));
    if (target === undefined || target === "all") return "Build";
    return SCRIPTS[target] ?? (target === "check" ? "Test" : "Shell");
}

function composeKind(args: readonly string[]): BackgroundTaskKind {
    return args.includes("up") ? "Server" : args.includes("build") ? "Build" : "Shell";
}
