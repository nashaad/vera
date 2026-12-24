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

const BLANK = /[\s;]*/y;
const ADDRESS = /(?:\d+(?:~\d+)?|\$|[+~]\d+)/y;
const ADDRESS_FLAGS = /[IM]*/y;
// `b`, `t`, `T` and `:` take a label; the others take nothing or a number.
const PLAIN_COMMAND = /(?:[pPdDgGhHxnNzF=]|[lLqQ][ \t]*\d*|[btT][ \t]*\w*|:[ \t]*\w+)/y;
const SUBSTITUTE_FLAGS = /[gpiI\d]*/y;
const COMMAND_END = /[ \t]*(?:[;\n]|(?=\})|(?=#)|$)/y;

function sedScriptOnlyReads(script: string): boolean {
    let at = 0;
    const take = (pattern: RegExp): string | undefined => {
        pattern.lastIndex = at;
        const match = pattern.exec(script);
        if (match === null) return undefined;
        at += match[0].length;
        return match[0];
    };
    const address = (): boolean => {
        if (script[at] !== "/") return take(ADDRESS) !== undefined;
        const end = delimitedEnd(script, at + 1, "/", true);
        if (end === undefined) return false;
        at = end;
        take(ADDRESS_FLAGS);
        return true;
    };
    while (true) {
        take(BLANK);
        if (at >= script.length) return true;
        if (script[at] === "#") {
            const newline = script.indexOf("\n", at);
            if (newline === -1) return true;
            at = newline;
            continue;
        }
        if (address()) {
            take(/[ \t]*/y);
            if (script[at] === ",") {
                at += 1;
                take(/[ \t]*/y);
                if (!address()) return false;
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
            if (delimiter === undefined || !/[!-/:-@[-`{-~]/.test(delimiter) || delimiter === "\\") {
                return false;
            }
            const middle = delimitedEnd(script, at + 2, delimiter, true);
            const end = middle === undefined
                ? undefined
                : delimitedEnd(script, middle, delimiter, false);
            if (end === undefined) return false;
            at = end;
            if (command === "s") take(SUBSTITUTE_FLAGS);
        } else if (take(PLAIN_COMMAND) === undefined) {
            return false;
        }
        if (take(COMMAND_END) === undefined) return false;
    }
}

// The index after the closing delimiter. GNU sed ends a pattern at a delimiter
// inside a bracket expression and BSD sed does not, so a pattern whose brackets
// are still open there has no single reading.
function delimitedEnd(
    script: string,
    start: number,
    delimiter: string,
    pattern: boolean,
): number | undefined {
    for (let index = start; index < script.length; index += 1) {
        const char = script[index]!;
        if (char === "\\") {
            index += 1;
        } else if (char === delimiter) {
            return pattern && hasOpenBracket(script.slice(start, index)) ? undefined : index + 1;
        } else if (char === "\n") {
            return undefined;
        }
    }
    return undefined;
}

function hasOpenBracket(pattern: string): boolean {
    for (let index = 0; index < pattern.length; index += 1) {
        if (pattern[index] === "\\") {
            index += 1;
            continue;
        }
        if (pattern[index] !== "[") continue;
        index += 1;
        if (pattern[index] === "^") index += 1;
        if (pattern[index] === "]") index += 1;
        while (index < pattern.length && pattern[index] !== "]") {
            const kind = pattern[index] === "[" ? pattern[index + 1] : undefined;
            if (kind !== undefined && ":.=".includes(kind)) {
                const close = pattern.indexOf(`${kind}]`, index + 2);
                if (close === -1) return true;
                index = close + 1;
            }
            index += 1;
        }
        if (index >= pattern.length) return true;
    }
    return false;
}
