
import { Language, Parser, type Node as SyntaxNode } from "web-tree-sitter";
import { join, dirname } from "node:path";
import { isCompiledRelease } from "../release/runtime-path.ts";

export type BashRedirectOperator =
    | ">"
    | ">>"
    | ">|"
    | "<"
    | "<<"
    | "<<<"
    | ">&"
    | "<&"
    | "&>"
    | "&>>"
    | "unknown";

export interface BashRedirect {
    readonly fileDescriptor?: string;
    readonly operator: BashRedirectOperator;
    readonly target?: string;
}

export interface BashWord {
    readonly source: string;
    // Absent when the shell decides the value.
    readonly value?: string;
}

export interface BashCommand {
    readonly kind: "command";
    readonly words: readonly string[];
    // The name and every argument as written, including those `words` drops.
    readonly written: readonly BashWord[];
    readonly redirects: readonly BashRedirect[];
    readonly hasNonLiteralWords: boolean;
    // Index in `words` where the first non-literal word sat. `words` drops
    // non-literal words, so a command name like $CMD leaves the next word in
    // the executable's place.
    readonly firstNonLiteralIndex?: number;
    // True when a top-level statement or chain holding the command ends in `&`,
    // which runs it in a subshell: a `cd` there changes no directory here.
    readonly background?: true;
}

export interface BashPipeline {
    readonly kind: "pipeline";
    readonly stages: readonly BashStatement[];
}

export type BashChainOperator = "&&" | "||" | ";" | "&";

export interface BashChain {
    readonly kind: "chain";
    readonly operator: BashChainOperator;
    readonly left: BashStatement;
    readonly right: BashStatement;
}

export interface BashLoop {
    readonly kind: "loop";
    readonly condition: readonly BashStatement[];
    readonly body: readonly BashStatement[];
}

export interface BashUnknown {
    readonly kind: "unknown";
    readonly text: string;
}

export type BashStatement =
    | BashCommand
    | BashPipeline
    | BashChain
    | BashLoop
    | BashUnknown;

export interface BashAssignment {
    readonly name: string;
    // True when it sits before a command and so lasts only for that command.
    readonly prefix: boolean;
    readonly literal: boolean;
    // The text assigned, when it is literal and not appended with `+=`.
    readonly value?: string;
    // A `for` loop variable; it is set to each word in turn.
    readonly loop?: true;
}

export interface ParsedBashScript {
    readonly assignments: readonly BashAssignment[];
    // A declaration, unset or function definition appears somewhere.
    readonly declares: boolean;
    readonly statements: readonly BashStatement[];
    readonly commands: readonly BashCommand[];
    readonly substitutions: readonly string[];
    // A `${X@P}`, `${X@E}` or `${!X}` appears somewhere: the shell reads the
    // variable's contents as a prompt string, escape string or variable name.
    // Also true for arithmetic over text the script supplies, because bash runs
    // a `$(...)` found in an array subscript there, however it was quoted.
    readonly evaluatesVariables: boolean;
    // A loop or a `${X:=word}` gives a variable text other than a number.
    readonly suppliesText: boolean;
    // The grammar could not read part of the script, so what bash runs may
    // differ from the statements here.
    readonly malformed: boolean;
}

const REDIRECT_OPERATORS = new Set<string>([
    ">",
    ">>",
    ">|",
    "<",
    "<<",
    "<<<",
    ">&",
    "<&",
    "&>",
    "&>>",
]);

const CHAIN_OPERATORS = new Set<string>(["&&", "||", ";", "&"]);

let parserPromise: Promise<Parser> | undefined;
let resolvedParser: Parser | undefined;

/** Loads the wasm grammar and constructs a ready `Parser`. Safe to call concurrently or repeatedly; the underlying work only happens once. */
export async function initBashParser(): Promise<void> {
    if (parserPromise === undefined) {
        parserPromise = createBashParser();
    }
    resolvedParser = await parserPromise;
}

export function isBashParserReady(): boolean {
    return resolvedParser !== undefined;
}

async function createBashParser(): Promise<Parser> {
    await Parser.init(isCompiledRelease() ? {
        locateFile: () => join(dirname(process.execPath), "node_modules", "web-tree-sitter", "tree-sitter.wasm"),
    } : undefined);
    const wasmUrl = isCompiledRelease()
        ? join(dirname(process.execPath), "node_modules", "tree-sitter-bash", "tree-sitter-bash.wasm")
        : new URL("./tree-sitter-bash.wasm", import.meta.resolve("tree-sitter-bash/package.json"));
    const bytes = new Uint8Array(await Bun.file(wasmUrl).arrayBuffer());
    const language = await Language.load(bytes);
    const parser = new Parser();
    parser.setLanguage(language);
    return parser;
}

export function parseBashScript(source: string): ParsedBashScript {
    if (resolvedParser === undefined) {
        throw new Error(
            "parseBashScript called before initBashParser() resolved",
        );
    }
    const root = parseKeepingLines(resolvedParser, source);
    if (root === undefined) {
        return {
            statements: [],
            commands: [],
            substitutions: [],
            assignments: [],
            declares: false,
            evaluatesVariables: false,
            suppliesText: false,
            malformed: false,
        };
    }

    const statements = convertSequence(root);
    const commands: BashCommand[] = [];
    for (const statement of statements) {
        collectCommands(statement, commands);
    }
    const substitutions = collectSubstitutions(root);
    const supplied = suppliedVariables(root);

    return {
        statements,
        commands,
        substitutions,
        evaluatesVariables: findEvaluatingExpansion(root) || findEvaluatingArithmetic(root, supplied),
        suppliesText: supplied.size > 0,
        malformed: root.hasError || misreadsScript(root),
        ...collectShellState(root),
    };
}

// Each repair parses the script again, so a script needing more stays misread.
const MAX_JOINED_LINES = 16;

// The grammar can read a line break as a space, as after a pipeline of three
// stages when the next line has a redirect. A `;` there means the same to bash.
function parseKeepingLines(parser: Parser, source: string): SyntaxNode | undefined {
    let text = source;
    let root = parser.parse(text)?.rootNode ?? undefined;
    for (let repairs = 0; root !== undefined && repairs < MAX_JOINED_LINES; repairs += 1) {
        const at = joinedLineBreak(root, text);
        if (at === undefined) {
            break;
        }
        text = `${text.slice(0, at)};${text.slice(at + 1)}`;
        root = parser.parse(text)?.rootNode ?? undefined;
    }
    return root;
}

// A line break inside one command that bash would end the command at.
function joinedLineBreak(root: SyntaxNode, text: string): number | undefined {
    let found: number | undefined;
    walk(root, (node) => {
        if (found !== undefined || node.type !== "command") {
            return;
        }
        const children = childrenOf(node);
        for (const [index, child] of children.slice(1).entries()) {
            const before = children[index]!;
            const gap = text.slice(before.endIndex, child.startIndex);
            const newline = gap.search(/(?<!\\)\n/);
            // A `;` would land in a comment, or before a heredoc body.
            if (newline === -1 || before.type === "comment") {
                continue;
            }
            const at = before.endIndex + newline;
            if (!text.slice(0, at).includes("<<")) {
                found = at;
                return;
            }
        }
    });
    return found;
}

function namedChildrenOf(node: SyntaxNode): SyntaxNode[] {
    return node.namedChildren.filter(isNode);
}

function childrenOf(node: SyntaxNode): SyntaxNode[] {
    return node.children.filter(isNode);
}

function fieldChildrenOf(node: SyntaxNode, field: string): SyntaxNode[] {
    return node.childrenForFieldName(field).filter(isNode);
}

function isNode(value: SyntaxNode | null): value is SyntaxNode {
    return value !== null;
}

function convertStatement(node: SyntaxNode): BashStatement {
    switch (node.type) {
        case "command":
            return convertCommand(node);
        case "redirected_statement":
            return convertRedirectedStatement(node);
        case "pipeline":
            return convertPipeline(node);
        case "list":
            return convertChain(node);
        case "for_statement":
        case "while_statement":
            return convertLoop(node);
        default:
            return { kind: "unknown", text: node.text };
    }
}

function convertCommand(node: SyntaxNode): BashCommand {
    const redirects: BashRedirect[] = [];
    const words: SyntaxNode[] = [];
    let herestring = false;
    for (const child of namedChildrenOf(node)) {
        if (child.type === "variable_assignment") {
            continue;
        }
        if (child.type === "file_redirect") {
            redirects.push(convertRedirect(child));
            words.push(...fieldChildrenOf(child, "destination").slice(1));
        } else if (child.type === "herestring_redirect") {
            herestring = true;
        } else {
            const name = child.type === "command_name" ? child.namedChild(0) : null;
            words.push(name ?? child);
        }
    }
    const command = withWords({
        kind: "command",
        words: [],
        written: [],
        redirects,
        hasNonLiteralWords: false,
    }, words);
    return herestring
        ? {
            ...command,
            hasNonLiteralWords: true,
            firstNonLiteralIndex: command.firstNonLiteralIndex ?? command.words.length,
        }
        : command;
}

function withWords(
    command: BashCommand,
    nodes: readonly SyntaxNode[],
): BashCommand {
    if (nodes.length === 0) {
        return command;
    }
    const words = [...command.words];
    const written = [...command.written];
    let { hasNonLiteralWords, firstNonLiteralIndex } = command;
    for (const node of nodes) {
        const value = literalWord(node);
        written.push({ source: node.text, ...(value === undefined ? {} : { value }) });
        if (value === undefined) {
            hasNonLiteralWords = true;
            firstNonLiteralIndex ??= words.length;
        } else if (value.length > 0) {
            words.push(value);
        }
    }
    return {
        ...command,
        words,
        written,
        hasNonLiteralWords,
        ...(firstNonLiteralIndex === undefined ? {} : { firstNonLiteralIndex }),
    };
}

// `select` shares the for_statement node but waits on input; leave it unknown.
function convertLoop(node: SyntaxNode): BashStatement {
    const body = node.childForFieldName("body");
    if (body === null || node.child(0)?.type === "select") {
        return { kind: "unknown", text: node.text };
    }
    return {
        kind: "loop",
        // The field also holds the `;` between conditions.
        condition: fieldChildrenOf(node, "condition")
            .filter((child) => child.isNamed)
            .map(convertStatement),
        body: convertSequence(body),
    };
}

// A statement followed by `&` runs in the background.
function convertSequence(parent: SyntaxNode): BashStatement[] {
    const statements: BashStatement[] = [];
    for (const child of childrenOf(parent)) {
        const last = statements.at(-1);
        if (child.type === "&" && last !== undefined) {
            statements[statements.length - 1] = inBackground(last);
        } else if (child.isNamed) {
            statements.push(convertStatement(child));
        }
    }
    return statements;
}

// Marks the commands whose `cd` the caller would otherwise track. A pipeline
// puts the directory back after it, and a loop holding a `cd` already leaves it
// unknown.
function inBackground(statement: BashStatement): BashStatement {
    switch (statement.kind) {
        case "command":
            return { ...statement, background: true };
        case "chain":
            return {
                ...statement,
                left: inBackground(statement.left),
                right: inBackground(statement.right),
            };
        case "pipeline":
        case "loop":
        case "unknown":
            return statement;
    }
}

function literalWord(node: SyntaxNode): string | undefined {
    if (node.type === "word" || node.type === "number") {
        return node.text.replace(/\\([\s\S])/g, (_, next: string) => next === "\n" ? "" : next);
    }
    if (node.type === "raw_string") {
        return node.text.slice(1, -1);
    }
    if (node.type === "ansi_c_string" && !node.text.includes("\\")) {
        return node.text.slice(2, -1);
    }
    if (node.type === "concatenation") {
        return literalConcatenation(node);
    }
    if (node.type !== "string") {
        return undefined;
    }
    let text = "";
    for (const child of namedChildrenOf(node)) {
        if (child.type !== "string_content") {
            return undefined;
        }
        text += child.text;
    }
    // Inside double quotes a backslash escapes only these.
    return text.replace(/\\([$`"\\\n])/g, (_, next: string) => next === "\n" ? "" : next);
}

// `".e"nv` is one literal word. A brace may be a list the shell expands.
function literalConcatenation(node: SyntaxNode): string | undefined {
    let text = "";
    let end = 0;
    for (const child of childrenOf(node)) {
        const value = child.type === "word" && /[{}]/.test(child.text)
            ? undefined
            : literalWord(child);
        if (value === undefined || child.startIndex - node.startIndex !== end) {
            return undefined;
        }
        text += value;
        end = child.endIndex - node.startIndex;
    }
    return end === node.text.length ? text : undefined;
}

function convertRedirectedStatement(node: SyntaxNode): BashStatement {
    const unknown: BashUnknown = { kind: "unknown", text: node.text };
    const body = node.childForFieldName("body");
    let statement: BashStatement = body === null ? unknown : convertStatement(body);
    for (const redirect of fieldChildrenOf(node, "redirect")) {
        const attached = redirect.type === "heredoc_redirect"
            ? attachHeredoc(statement, redirect)
            : attachRedirects(
                statement,
                [convertRedirect(redirect)],
                fieldChildrenOf(redirect, "destination").slice(1),
            );
        if (attached === undefined) {
            return unknown;
        }
        statement = attached;
    }
    return statement;
}

// The grammar puts the rest of the opening line under the here-document:
// further redirects, arguments, and any pipeline or chain.
function attachHeredoc(
    statement: BashStatement,
    node: SyntaxNode,
): BashStatement | undefined {
    const parts = namedChildrenOf(node).filter((child) =>
        !child.type.startsWith("heredoc_")
    );
    if (parts.some((child) => child.type === "ERROR" || child.hasError)) {
        return undefined;
    }
    const files = parts.filter((child) => child.type === "file_redirect");
    let result = attachRedirects(
        statement,
        [{ operator: "<<" }, ...files.map(convertRedirect)],
        [
            ...fieldChildrenOf(node, "argument"),
            ...files.flatMap((file) => fieldChildrenOf(file, "destination").slice(1)),
        ],
    );
    const pipeline = parts.find((child) => child.type === "pipeline");
    if (result !== undefined && pipeline !== undefined) {
        result = {
            kind: "pipeline",
            stages: [result, ...namedChildrenOf(pipeline).map(convertStatement)],
        };
    }
    const right = node.childForFieldName("right");
    const operator = childrenOf(node).find((child) =>
        !child.isNamed && CHAIN_OPERATORS.has(child.type)
    );
    if (result !== undefined && right !== null) {
        if (operator === undefined) {
            return undefined;
        }
        result = {
            kind: "chain",
            operator: operator.type as BashChainOperator,
            left: result,
            right: convertStatement(right),
        };
    }
    return result;
}

// `args` are words the grammar read as part of a redirect.
function attachRedirects(
    statement: BashStatement,
    redirects: readonly BashRedirect[],
    args: readonly SyntaxNode[],
): BashStatement | undefined {
    if (statement.kind === "command") {
        return withWords(
            { ...statement, redirects: [...statement.redirects, ...redirects] },
            args,
        );
    }
    if (statement.kind === "pipeline") {
        const last = statement.stages.at(-1);
        const replacement = last === undefined
            ? undefined
            : attachRedirects(last, redirects, args);
        return replacement === undefined
            ? undefined
            : { ...statement, stages: [...statement.stages.slice(0, -1), replacement] };
    }
    if (statement.kind === "chain") {
        const right = attachRedirects(statement.right, redirects, args);
        return right === undefined ? undefined : { ...statement, right };
    }
    return undefined;
}

function convertRedirect(node: SyntaxNode): BashRedirect {
    const descriptor = node.childForFieldName("descriptor");
    const destination = node.childForFieldName("destination");
    const fileDescriptor = descriptor === null ? {} : { fileDescriptor: descriptor.text };
    // `<>` and the like parse as an error; read them as a write to anywhere.
    if (childrenOf(node).some((child) => child.type === "ERROR")) {
        return { ...fileDescriptor, operator: ">" };
    }
    const operatorNode = childrenOf(node).find((child) =>
        !child.isNamed && REDIRECT_OPERATORS.has(child.type)
    );
    const operator = (operatorNode?.type ?? "unknown") as BashRedirectOperator;
    const target = destination === null ? undefined : literalWord(destination);
    return {
        ...fileDescriptor,
        operator,
        ...(target === undefined ? {} : { target }),
    };
}

function convertPipeline(node: SyntaxNode): BashPipeline {
    return {
        kind: "pipeline",
        stages: namedChildrenOf(node).map(convertStatement),
    };
}

function convertChain(node: SyntaxNode): BashStatement {
    const [left, right] = namedChildrenOf(node);
    const operatorNode = childrenOf(node).find((child) =>
        !child.isNamed && CHAIN_OPERATORS.has(child.type)
    );
    if (left === undefined || right === undefined || operatorNode === undefined) {
        return { kind: "unknown", text: node.text };
    }
    return {
        kind: "chain",
        operator: operatorNode.type as BashChainOperator,
        left: convertStatement(left),
        right: convertStatement(right),
    };
}

/** Every simple command inside a statement, including loop conditions and bodies. */
export function commandsOf(statement: BashStatement): BashCommand[] {
    const commands: BashCommand[] = [];
    collectCommands(statement, commands);
    return commands;
}

function collectCommands(statement: BashStatement, into: BashCommand[]): void {
    if (statement.kind === "command") {
        into.push(statement);
        return;
    }
    if (statement.kind === "loop") {
        for (const inner of [...statement.condition, ...statement.body]) {
            collectCommands(inner, into);
        }
        return;
    }
    if (statement.kind === "pipeline") {
        for (const stage of statement.stages) {
            collectCommands(stage, into);
        }
        return;
    }
    if (statement.kind === "chain") {
        collectCommands(statement.left, into);
        collectCommands(statement.right, into);
    }
}

function collectSubstitutions(root: SyntaxNode): string[] {
    const substitutions: string[] = [];
    walk(root, (node) => {
        if (
            node.type === "command_substitution"
            || node.type === "process_substitution"
        ) {
            substitutions.push(...substitutionBodies(node));
        } else if (node.type === "expansion" || isExpandingHeredoc(node)) {
            // The grammar leaves backticks here as plain text.
            substitutions.push(
                ...backtickBodies(node.text).flatMap((body) => unescapedBackticks(body, true)),
            );
        }
    });
    return substitutions;
}

// Everything between the delimiters: a substitution can hold several statements.
function substitutionBodies(node: SyntaxNode): readonly string[] {
    const open = node.child(0)?.text ?? "";
    const close = node.child(node.childCount - 1)?.text ?? "";
    const text = node.text;
    const body = text.slice(open.length, close === ")" || close === "`" ? -close.length : undefined);
    if (body.trim().length === 0) {
        return [];
    }
    return open === "`" ? unescapedBackticks(body, isQuoted(node)) : [body];
}

// Bash drops one backslash before `, $ and \ inside backticks, and before " too
// when they sit in double quotes. Where that is unclear, both readings count.
function unescapedBackticks(body: string, quoted: boolean): readonly string[] {
    const plain = body.replace(/\\([$`\\])/g, "$1");
    return quoted ? [...new Set([plain, body.replace(/\\([$`\\"])/g, "$1")])] : [plain];
}

function isQuoted(node: SyntaxNode): boolean {
    for (let parent = node.parent; parent !== null; parent = parent.parent) {
        if (parent.type === "string" || parent.type === "heredoc_body") return true;
    }
    return false;
}

const NUMERIC_LOOP_WORD = /^(?:-?\d+|\{-?\d+\.\.-?\d+(?:\.\.-?\d+)?\}|\$\(seq(?: -?\d+)+\))$/;
// `${X:=word}` and `${X=word}` set X.
const ASSIGNING_EXPANSION = /^\$\{([A-Za-z_]\w*):?=/;
// `${X:offset}`; a `-`, `=`, `?` or `+` after the colon is another operator.
const OFFSET_EXPANSION = /^\$\{[^:}]+:(?![-=?+])/;
const ARITHMETIC_TEXT = /\$\(\(|\$\[|\$\{[^}]*[[:]/;

function suppliedVariables(root: SyntaxNode): ReadonlySet<string> {
    const supplied = new Set<string>();
    walk(root, (node) => {
        if (node.type === "for_statement") {
            const values = fieldChildrenOf(node, "value");
            if (values.length === 0 || values.some(({ text }) => !NUMERIC_LOOP_WORD.test(text))) {
                supplied.add(node.childForFieldName("variable")?.text ?? "");
            }
        } else if (node.type === "expansion") {
            const assigned = ASSIGNING_EXPANSION.exec(node.text)?.[1];
            if (assigned !== undefined) supplied.add(assigned);
        }
    });
    return supplied;
}

// Arithmetic evaluates a variable's text again, and a subscript in that text may
// hold a command. Values from the environment are trusted; ones the script
// supplies, positional parameters and command output are not.
function findEvaluatingArithmetic(root: SyntaxNode, supplied: ReadonlySet<string>): boolean {
    const contexts: string[] = [];
    const reparsed: string[] = [];
    walk(root, (node) => {
        if (node.type === "arithmetic_expansion") {
            contexts.push(node.text.replace(/^\$(?:\(\(|\[)/, ""));
        } else if (node.type === "subscript") {
            contexts.push(node.text.slice(node.text.indexOf("[") + 1));
        } else if (node.type === "expansion") {
            const offset = OFFSET_EXPANSION.exec(node.text)?.[0];
            if (offset !== undefined) contexts.push(node.text.slice(offset.length));
            reparsed.push(...backtickBodies(node.text));
        } else if (isExpandingHeredoc(node)) {
            reparsed.push(...backtickBodies(node.text));
            contexts.push(...[...node.text.matchAll(/\$\(\((.*?)\)\)/gs)].map((match) => match[1]!));
        }
    });
    if (supplied.size > 0 && reparsed.some((text) => ARITHMETIC_TEXT.test(text))) {
        return true;
    }
    return contexts.some((text) =>
        /['"`\\]|\$[\d@*({]/.test(text.replace(/\$\{#?[A-Za-z_]\w*\}/g, (match) => match.replace(/[${}#]/g, " ")))
        || (text.match(/[A-Za-z_]\w*/g) ?? []).some((name) => supplied.has(name))
    );
}

// `@P` expands the value as a prompt string, which runs a command
// substitution inside it. `@E` expands escapes such as `$'...'`. `${!X}` reads
// the variable that X names. `${!P*}`, `${!P@}` and `${!A[@]}` only list names.
const EVALUATING_EXPANSION = /^\$\{(?:![A-Za-z_]\w*(?![\w*@]|\[\s*[@*]\s*\])|[^}]*@[PE]\})/;

function findEvaluatingExpansion(root: SyntaxNode): boolean {
    let found = false;
    walk(root, (node) => {
        if (node.type === "expansion" && EVALUATING_EXPANSION.test(node.text)) {
            found = true;
        }
    });
    return found;
}

function collectShellState(
    root: SyntaxNode,
): Pick<ParsedBashScript, "assignments" | "declares"> {
    const assignments: BashAssignment[] = [];
    let declares = false;
    walk(root, (node) => {
        if (
            node.type === "declaration_command"
            || node.type === "unset_command"
            || node.type === "function_definition"
        ) {
            declares = true;
        } else if (node.type === "variable_assignment") {
            const word = node.childForFieldName("value");
            const value = word === null ? "" : literalWord(word);
            const appends = node.children.some((child) => child?.type === "+=");
            assignments.push({
                name: node.childForFieldName("name")?.text ?? "",
                prefix: node.parent?.type === "command",
                literal: value !== undefined,
                ...(value === undefined || appends ? {} : { value }),
            });
        } else if (node.type === "for_statement") {
            const name = node.childForFieldName("variable")?.text ?? "";
            assignments.push({ name, prefix: false, literal: false, loop: true });
        }
    });
    return { assignments, declares };
}

function isExpandingHeredoc(node: SyntaxNode): boolean {
    if (node.type !== "heredoc_body") {
        return false;
    }
    const start = node.parent === null
        ? undefined
        : namedChildrenOf(node.parent).find((child) => child.type === "heredoc_start");
    return start !== undefined && !/['"\\]/.test(start.text);
}

function backtickBodies(text: string): string[] {
    return [...text.matchAll(/\\[\s\S]|`((?:\\[\s\S]|[^`\\])*)`/g)]
        .flatMap((match) => match[1] === undefined ? [] : [match[1]]);
}

function walk(node: SyntaxNode, visit: (node: SyntaxNode) => void): void {
    visit(node);
    for (const child of namedChildrenOf(node)) {
        walk(child, visit);
    }
}

// Places where the grammar reports no error but reads the text unlike bash, so
// a command could run without appearing in the parsed script.
function misreadsScript(root: SyntaxNode): boolean {
    const source = (from: number, to?: number) =>
        root.text.slice(from - root.startIndex, to === undefined ? undefined : to - root.startIndex);
    let found = false;
    walk(root, (node) => {
        found ||= SINGLE_LINE_NODES.has(node.type) && hidesLineBreak(node)
            || node.type === "for_statement" && hidesLineBreak(node, "value")
            || node.type === "heredoc_redirect" && misreadsHeredoc(node, source(node.startIndex));
    });
    return found || hidesSubstitution(root);
}

const SINGLE_LINE_NODES = new Set(["command", "file_redirect", "herestring_redirect"]);

// The grammar takes a line that starts with a backslash as more words of the
// command before it.
function hidesLineBreak(node: SyntaxNode, field?: string): boolean {
    const children = field === undefined ? childrenOf(node) : fieldChildrenOf(node, field);
    let end: number | undefined;
    for (const child of children) {
        const gap = end === undefined
            ? ""
            : node.text.slice(end - node.startIndex, child.startIndex - node.startIndex);
        if (!/^(?:[ \t\r]|\\\n)*$/.test(gap) || /^\s*\n/.test(child.text)) {
            return true;
        }
        end = child.endIndex;
    }
    return false;
}

// True unless the body ends where bash ends it: at the first line that is the
// delimiter alone. `text` runs from the operator to the end of the script.
function misreadsHeredoc(node: SyntaxNode, text: string): boolean {
    const parts = namedChildrenOf(node);
    const start = parts.find((child) => child.type === "heredoc_start");
    const close = parts.find((child) => child.type === "heredoc_end");
    if (start === undefined || close === undefined) {
        return true;
    }
    const unquoted = start.text.replace(/'[^']*'|"[^"]*"|\\./g, "");
    const [opening = "", ...lines] = text.split("\n");
    // Several here-documents on one line take their bodies in turn.
    if (/[;&|()<>\s]/.test(unquoted) || /<</.test(opening.slice(2).replaceAll("<<<", ""))) {
        return true;
    }
    const delimiter = start.text.replace(/['"\\]/g, "");
    const end = lines.findIndex((line) =>
        (text.startsWith("<<-") ? line.replace(/^\t+/, "") : line) === delimiter
    );
    const parsedEnd = text.slice(0, close.endIndex - node.startIndex).split("\n").length - 2;
    return end === -1 || end !== parsedEnd;
}

const PARSED_SPANS = new Set(["command_substitution", "process_substitution", "arithmetic_expansion", "comment"]);

// True when the text still opens a substitution once every one the grammar
// found, and every quote that makes one literal, is blanked out.
function hidesSubstitution(root: SyntaxNode): boolean {
    const text = root.text.split("");
    const blank = (node: SyntaxNode) => {
        text.fill(" ", node.startIndex - root.startIndex, node.endIndex - root.startIndex);
    };
    const visit = (node: SyntaxNode, inExpansion: boolean) => {
        const literal = node.type === "raw_string" || node.type === "ansi_c_string";
        if (
            PARSED_SPANS.has(node.type)
            // Inside `"${x:-'...'}"` a single quote quotes nothing.
            || (literal && !inExpansion)
            || (node.type === "heredoc_body" && !isExpandingHeredoc(node))
            || node.type === "heredoc_start"
        ) {
            blank(node);
            return;
        }
        if (node.type === "expansion") {
            // Backticks here are collected from the text; see collectSubstitutions.
            const own = node.text;
            for (const { index, 0: { length } } of own.matchAll(/\\[\s\S]|`(?:\\[\s\S]|[^`\\])*`/g)) {
                text.fill(" ", node.startIndex - root.startIndex + index, node.startIndex - root.startIndex + index + length);
            }
        }
        for (const child of namedChildrenOf(node)) {
            visit(child, inExpansion || node.type === "expansion");
        }
        if (node.type === "expansion") {
            const rest = text.slice(node.startIndex - root.startIndex, node.endIndex - root.startIndex).join("");
            if (/[<>]\(/.test(rest)) hidden = true;
        }
    };
    let hidden = false;
    visit(root, false);
    return hidden || /\$\(/.test(text.join("").replace(/\\[\s\S]/g, "  "));
}
