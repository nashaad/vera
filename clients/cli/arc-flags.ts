interface ParsedFlags {
    values: Record<string, unknown>;
    positional: string[];
    json: boolean;
    afterSeparator: string[];
}

const kebab = (name: string): string => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
export function bounded(value: string): string {
    let end = 0;
    let count = 0;
    for (const character of value) {
        if (count === 80) break;
        end += character.length;
        count++;
    }
    return value.slice(0, end);
}

export function parseFlags(args: readonly string[], allowed: readonly string[], clears: readonly string[] = [], allowJson = true): ParsedFlags {
    const values: Record<string, unknown> = {};
    const positional: string[] = [];
    const afterSeparator: string[] = [];
    let json = false;
    let endOfFlags = false;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i]!;
        if (endOfFlags) {
            positional.push(arg);
            afterSeparator.push(arg);
            continue;
        }
        if (arg === "--") {
            endOfFlags = true;
            continue;
        }
        if (!allowJson && (arg === "--json" || arg.startsWith("--json="))) throw new Error("unknown flag: --json");
        if (arg === "--json") {
            if (json) throw new Error("--json was given twice.");
            json = true;
            continue;
        }
        if (!arg.startsWith("--")) {
            positional.push(arg);
            continue;
        }
        const equal = arg.indexOf("=");
        const flag = equal < 0 ? arg : arg.slice(0, equal);
        const clear = flag.startsWith("--clear-");
        const name = (clear ? clears : allowed).find((field) => `--${clear ? "clear-" : ""}${kebab(field)}` === flag);
        if (flag === "--json" && equal >= 0) throw new Error("--json does not take a value.");
        if (name === undefined) throw new Error(`unknown flag: ${bounded(flag)}`);
        if ((clear || name === "includeArchived" || name === "excludeArchived") && equal >= 0) {
            throw new Error(`${flag} does not take a value.`);
        }
        if (name in values) {
            if (clear !== (values[name] === null)) {
                throw new Error(`--${kebab(name)} and --clear-${kebab(name)} cannot be used together`);
            }
            throw new Error(`${flag} was given twice.`);
        }
        if (clear || name === "includeArchived" || name === "excludeArchived") {
            values[name] = clear ? null : true;
            continue;
        }
        const value = equal >= 0 ? arg.slice(equal + 1) : args[++i];
        if (value === undefined) throw new Error(`${flag} needs a value`);
        if (equal < 0 && value.startsWith("--")) {
            throw new Error(`${flag} needs a value. To pass text that starts with two dashes, write ${flag}=${bounded(value)}.`);
        }
        if (name === "priority" || name === "limit" || name === "maxPriority" || name === "staleAfterMs" || name === "baseVersion" || name === "afterSequence") {
            if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error(`${flag} needs an integer`);
            values[name] = Number(value);
        } else {
            values[name] = value;
        }
    }
    return { values, positional, json, afterSeparator };
}

export function checkExtraPositionals(parsed: ParsedFlags, maximum: number, duplicateLabel?: string): void {
    if (parsed.positional.length <= maximum) return;
    const beforeSeparator = parsed.positional.length - parsed.afterSeparator.length;
    const extraAfterSeparator = parsed.afterSeparator.slice(Math.max(0, maximum - beforeSeparator));
    if (extraAfterSeparator.some((value) => value.startsWith("-"))) throw new Error("Flags go before '--'.");
    if (duplicateLabel !== undefined) throw new Error(`${duplicateLabel} was given twice.`);
    const extra = parsed.positional[maximum]!;
    throw new Error(`${extra.startsWith("-") ? "unknown flag" : "unexpected argument"}: ${bounded(extra)}`);
}

export function checkTodoFilters(values: Record<string, unknown>): void {
    if ("project" in values || "epic" in values) {
        throw new Error("Todos are outside projects and epics; project and epic filters do not apply");
    }
}
