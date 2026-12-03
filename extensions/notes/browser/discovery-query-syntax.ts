export type SearchScope = "here" | "all";
export type SearchField = "any" | "text" | "title";

export interface ParsedQuery {
    readonly bodyOnly: boolean;
    readonly text: string;
    readonly title: string;
    readonly scope: SearchScope;
    readonly error: string;
}

export interface QueryParts {
    readonly scope: SearchScope;
    readonly field: SearchField;
    readonly title: string;
    readonly words: string;
}

export const SCOPE_ERROR = "Use one scope: in:here or in:all.";
export const TITLE_ERROR = 'Use title:word or title:"two words".';

export function parseQuery(raw: string): ParsedQuery {
    const parts = raw.match(/(?:[^\s"]|"[^"]*"?)+/gu) ?? [];
    const text: string[] = [];
    let title = "";
    let scope = "";
    let error = "";
    let bodyOnly = false;
    for (const part of parts) {
        if (part === "field:text") {
            bodyOnly = true;
            continue;
        }
        const match = /^(in|title):(.*)$/i.exec(part);
        if (!match) {
            text.push(part);
            continue;
        }
        const key = match[1]!.toLowerCase();
        const value = match[2]!;
        if (key === "in") {
            if (scope || (value !== "all" && value !== "here")) error = SCOPE_ERROR;
            scope = value;
            continue;
        }
        if (title || !value || (value.startsWith('"') && !value.endsWith('"')) || !/[\p{L}\p{N}]/u.test(value)) error = TITLE_ERROR;
        title = value.replace(/^"|"$/g, "");
    }
    return { bodyOnly, text: text.join(" "), title, scope: scope === "here" ? "here" : "all", error };
}

export function composeQuery(parts: QueryParts): string {
    const title = parts.title.trim().replaceAll('"', "");
    return [
        parts.field === "text" ? "field:text" : "",
        parts.scope === "here" ? "in:here" : "",
        parts.field === "title" && title ? `title:"${title}"` : "",
        parts.words,
    ].filter(Boolean).join(" ");
}
