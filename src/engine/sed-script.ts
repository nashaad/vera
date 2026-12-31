// A sed script can write files (`w`, `s///w`) and run programs (`e`, `s///e`),
// so sed only reads when every option and every command in the script is one of
// the forms listed here. Anything else is left for review.

const SHORT_FLAGS = /^-[nErsuz]*(e?)([\s\S]*)$/;
const LONG_FLAGS = new Set([
    "--quiet", "--silent", "--regexp-extended", "--separate", "--unbuffered",
    "--null-data", "--posix", "--help", "--version",
]);

export function sedOnlyReads(args: readonly string[]): boolean {
    const scripts: string[] = [];
    const operands: string[] = [];
    for (let index = 0; index < args.length; index += 1) {
        const word = args[index]!;
        if (word === "--") {
            operands.push(...args.slice(index + 1));
            break;
        }
        if (!word.startsWith("-") || word === "-") {
            operands.push(word);
            continue;
        }
        if (LONG_FLAGS.has(word)) {
            continue;
        }
        let script: string | undefined;
        if (word === "--expression") {
            script = args[index += 1];
        } else if (word.startsWith("--expression=")) {
            script = word.slice("--expression=".length);
        } else {
            const [, takesScript, rest] = SHORT_FLAGS.exec(word) ?? [];
            if (takesScript === undefined || (takesScript === "" && rest !== "")) {
                return false;
            }
            if (takesScript === "") {
                continue;
            }
            script = rest === "" ? args[index += 1] : rest;
        }
        // BSD sed stops at the first operand and would read that as the script.
        if (script === undefined || operands.length > 0) {
            return false;
        }
        scripts.push(script);
    }
    if (scripts.length === 0) {
        const [script] = operands;
        return script === undefined || sedScriptOnlyReads(script);
    }
    return scripts.every(sedScriptOnlyReads);
}

function sedScriptOnlyReads(script: string): boolean {
    // Seds disagree on whether a delimiter inside a bracket expression ends the
    // pattern. The common reading must be safe, and the other must be safe or
    // one that sed refuses to parse.
    return readScript(script, true) === "reads" && readScript(script, false) !== "unsafe";
}

type ScriptReading = "reads" | "invalid" | "unsafe";

const BLANK = /[\s;]*/y;
const ADDRESS = /(?:\d+(?:~\d+)?|\$|[+~]\d+)/y;
const ADDRESS_FLAGS = /[IM]*/y;
// `b`, `t`, `T` and `:` take a label; the others take nothing or a number.
const PLAIN_COMMAND = /(?:[pPdDgGhHxnNzF=]|[lLqQ][ \t]*\d*|[btT][ \t]*\w*|:[ \t]*\w+)/y;
// One line of literal output, which ends the script.
const TEXT_COMMAND = /[aic]\\?[^\\\n]*$/y;
const SUBSTITUTE_FLAGS = /[gpiImM\d]*/y;
const COMMAND_END = /[ \t]*(?:[;\n]|(?=\})|(?=#)|$)/y;
const DELIMITER = /[!-/:-@[\]-`{-~]/;

function readScript(script: string, bracketsQuote: boolean): ScriptReading {
    let at = 0;
    const take = (pattern: RegExp): string | undefined => {
        pattern.lastIndex = at;
        const match = pattern.exec(script);
        if (match === null) return undefined;
        at += match[0].length;
        return match[0];
    };
    const address = (): boolean => {
        const custom = script[at] === "\\" ? script[at + 1] : undefined;
        if (script[at] !== "/" && custom === undefined) return take(ADDRESS) !== undefined;
        if (custom !== undefined && !DELIMITER.test(custom)) return false;
        const end = delimitedEnd(script, at + (custom === undefined ? 1 : 2), custom ?? "/", bracketsQuote);
        if (end === undefined) return false;
        at = end;
        take(ADDRESS_FLAGS);
        return true;
    };
    while (true) {
        take(BLANK);
        if (at >= script.length) return "reads";
        if (script[at] === "#") {
            const newline = script.indexOf("\n", at);
            if (newline === -1) return "reads";
            at = newline;
            continue;
        }
        if (address()) {
            take(/[ \t]*/y);
            if (script[at] === ",") {
                at += 1;
                take(/[ \t]*/y);
                if (!address()) return "unsafe";
            }
        }
        take(/[ \t!]*/y);
        const command = script[at];
        if (command === "{") {
            at += 1;
            continue;
        }
        if (command === "}") {
            at += 1;
        } else if (command === "s" || command === "y") {
            const delimiter = script[at + 1];
            if (delimiter === undefined || !DELIMITER.test(delimiter)) return "unsafe";
            const middle = delimitedEnd(script, at + 2, delimiter, bracketsQuote);
            const end = middle === undefined
                ? undefined
                : delimitedEnd(script, middle, delimiter, false);
            if (end === undefined) return "invalid";
            at = end;
            if (command === "s") take(SUBSTITUTE_FLAGS);
            if (take(COMMAND_END) === undefined) {
                return /[ewW\s]/.test(script[at]!) ? "unsafe" : "invalid";
            }
            continue;
        } else if (take(TEXT_COMMAND) !== undefined) {
            return "reads";
        } else if (take(PLAIN_COMMAND) === undefined) {
            return "unsafe";
        }
        if (take(COMMAND_END) === undefined) return "unsafe";
    }
}

// The index after the closing delimiter.
function delimitedEnd(
    script: string,
    start: number,
    delimiter: string,
    bracketsQuote: boolean,
): number | undefined {
    for (let index = start; index < script.length; index += 1) {
        const char = script[index]!;
        if (char === "\\") {
            index += 1;
        } else if (char === delimiter) {
            return index + 1;
        } else if (char === "\n") {
            return undefined;
        } else if (char === "[" && bracketsQuote) {
            const end = bracketEnd(script, index);
            if (end === undefined) return undefined;
            index = end;
        }
    }
    return undefined;
}

// The index of the `]` that closes the bracket expression opened at `start`.
function bracketEnd(script: string, start: number): number | undefined {
    let index = start + 1;
    if (script[index] === "^") index += 1;
    if (script[index] === "]") index += 1;
    for (; index < script.length && script[index] !== "\n"; index += 1) {
        if (script[index] === "]") return index;
        const kind = script[index] === "[" ? script[index + 1] : undefined;
        if (kind !== undefined && ":.=".includes(kind)) {
            const close = script.indexOf(`${kind}]`, index + 2);
            if (close === -1) return undefined;
            index = close + 1;
        }
    }
    return undefined;
}
