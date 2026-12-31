import {
    CodeRenderable,
    TextAttributes,
    type MarkdownRenderable,
    type MouseEvent,
    TextTableRenderable,
    type TextChunk,
    type TextRenderable,
} from "@opentui/core";
import { Parser } from "htmlparser2";
import { Lexer } from "marked";
import { fileURLToPath } from "node:url";

import { isSupportedLink } from "../shared/link-policy.ts";
import { linkToOpen } from "./runnable-file.ts";
import { spawnUrl } from "../../src/url-opener.ts";
import { TUI_MARKDOWN_REFERENCE_LIMIT, TUI_MARKDOWN_SCAN_LIMIT } from "./right-pane-documents.ts";

export type TuiLinkOpener = (url: string) => void | Promise<void>;
export type TuiLocalLinkOpener = (path: string) => void | Promise<void>;
export type TuiLocalFileCheck = (path: string) => Promise<boolean>;

export function tuiLocalLinkTarget(href: string): string | undefined {
    if (!href || /[\u0000-\u001f\u007f]/.test(href)) return undefined;
    if (/^file:/i.test(href)) {
        try {
            const url = new URL(href);
            if (url.hostname && url.hostname !== "localhost") return undefined;
            const path = fileURLToPath(url);
            return /[\u0000-\u001f\u007f]/.test(path) ? undefined : path;
        } catch {
            return undefined;
        }
    }
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|[?#])/i.test(href)) return undefined;
    try {
        const path = decodeURIComponent(href.split(/[?#]/, 1)[0] ?? "");
        return !path || /[\u0000-\u001f\u007f]/.test(path) ? undefined : path;
    } catch {
        return undefined;
    }
}

interface LinkTarget {
    readonly href: string;
    readonly label: string;
}

interface LinkRegion {
    readonly start: number;
    readonly end: number;
    readonly href: string;
}

interface LineInfo {
    readonly lineStartCols: readonly number[];
    readonly lineWidthCols: readonly number[];
}

interface TuiTextRenderableForHitTesting {
    readonly plainText: string;
    readonly lineInfo: LineInfo;
    readonly screenX: number;
    readonly screenY: number;
    readonly scrollX: number;
    readonly scrollY: number;
}

interface TuiMarkdownRenderableForHitTesting extends TuiTextRenderableForHitTesting {
    readonly content: string;
}

interface TableLayout {
    readonly columnOffsets: readonly number[];
    readonly columnWidths: readonly number[];
    readonly rowOffsets: readonly number[];
    readonly rowHeights: readonly number[];
}

interface TableCell {
    readonly textBufferView: {
        readonly lineInfo: LineInfo;
    };
}

interface TuiMarkdownTableForHitTesting {
    readonly content: readonly (readonly (readonly TextChunk[] | null | undefined)[])[];
    readonly _cells: readonly (readonly TableCell[])[];
    readonly _layout: TableLayout;
    readonly _cellPaddingX: number;
    readonly _cellPaddingY: number;
    readonly screenX: number;
    readonly screenY: number;
}

interface TuiMousePosition {
    readonly x: number;
    readonly y: number;
}

export function isSupportedTuiLink(url: string): boolean {
    return isSupportedLink(url);
}

export function activateTuiLink(
    url: string,
    openLink: TuiLinkOpener,
): boolean {
    if (!isSupportedTuiLink(url)) return false;

    try {
        const result = openLink(url);
        if (result !== undefined) {
            void Promise.resolve(result).catch(() => undefined);
        }
    } catch {
        // A missing platform opener must not interrupt transcript interaction.
    }
    return true;
}

export function openTuiLink(url: string): void {
    if (!isSupportedTuiLink(url)) return;

    spawnUrl(linkToOpen(url));
}

export function installTuiMarkdownLinkHandlers(
    markdown: MarkdownRenderable,
    openLink: TuiLinkOpener,
    openLocalLink?: TuiLocalLinkOpener,
    isLocalFile?: TuiLocalFileCheck,
): void {
    for (const child of markdownDescendants(markdown)) {
        if (child instanceof CodeRenderable) {
            const mentions = isLocalFile !== undefined && openLocalLink !== undefined
                && child.filetype === "markdown" && child.onChunks !== undefined;
            if (mentions) decorateSourceReferences(child, isLocalFile);
            child.onMouseUp = (event: MouseEvent) => {
                if (event.button !== 0 || child.hasSelection()) return;

                const known = mentions ? knownSourceFiles(child) : undefined;
                activateMouseLink(tuiMarkdownLinkAtMouse(child, event, known), event, openLink, openLocalLink);
            };
            continue;
        }

        child.onMouseUp = (event: MouseEvent) => {
            if (event.button !== 0 || child.hasSelection()) return;

            activateMouseLink(tuiMarkdownTableLinkAtMouse(child, event), event, openLink, openLocalLink);
        };
    }
}

function activateMouseLink(
    href: string | undefined,
    event: MouseEvent,
    openLink: TuiLinkOpener,
    openLocalLink?: TuiLocalLinkOpener,
): void {
    if (href === undefined) return;
    const localTarget = openLocalLink === undefined ? undefined : tuiLocalLinkTarget(href);
    if (localTarget === undefined && !isSupportedTuiLink(href)) return;

    event.preventDefault();
    event.stopPropagation();
    if (localTarget !== undefined && openLocalLink !== undefined) {
        try {
            void Promise.resolve(openLocalLink(localTarget)).catch(() => undefined);
        } catch {
            return;
        }
        return;
    }
    activateTuiLink(href, openLink);
}

export function tuiMarkdownLinkAtMouse(
    renderable: TuiMarkdownRenderableForHitTesting,
    event: TuiMousePosition,
    knownFiles?: ReadonlySet<string>,
): string | undefined {
    return linkRegionAtMouse(
        renderable,
        linkRegions(renderable.content, renderable.plainText, knownFiles),
        event,
    );
}

export function tuiTextLinkAtMouse(
    renderable: TuiTextRenderableForHitTesting,
    event: TuiMousePosition,
): string | undefined {
    return linkRegionAtMouse(renderable, bareLinkRegions(renderable.plainText), event);
}

export function installTuiTextLinkHandler(
    text: TextRenderable,
    openLink: TuiLinkOpener,
    openLocalLink?: TuiLocalLinkOpener,
): void {
    text.onMouseUp = (event: MouseEvent) => {
        if (event.button !== 0 || text.hasSelection()) return;

        activateMouseLink(tuiTextLinkAtMouse(text, event), event, openLink, openLocalLink);
    };
}

function linkRegionAtMouse(
    renderable: TuiTextRenderableForHitTesting,
    regions: readonly LinkRegion[],
    event: TuiMousePosition,
): string | undefined {
    const row = event.y - renderable.screenY + renderable.scrollY;
    const column = event.x - renderable.screenX + renderable.scrollX;
    const line = Math.floor(row);
    const info = renderable.lineInfo;
    const lineStart = info.lineStartCols[line];
    const lineWidth = info.lineWidthCols[line];

    if (lineStart === undefined || lineWidth === undefined) return undefined;
    if (column < 0 || column >= lineWidth) return undefined;

    const displayOffset = lineStart + column;
    return regions.find((region) => {
        const start = displayWidth(renderable.plainText.slice(0, region.start));
        const end = displayWidth(renderable.plainText.slice(0, region.end));
        return displayOffset >= start && displayOffset < end;
    })?.href;
}

function tuiMarkdownTableLinkAtMouse(
    table: TextTableRenderable,
    event: TuiMousePosition,
): string | undefined {
    // OpenTUI exposes table link chunks but keeps their cell geometry private; mirror that geometry here so clicks stay in the client-owned renderer.
    const internal = table as unknown as TuiMarkdownTableForHitTesting;
    const localX = event.x - internal.screenX;
    const localY = event.y - internal.screenY;
    const { _layout: layout } = internal;
    const row = tableCoordinateIndex(
        layout.rowOffsets,
        layout.rowHeights,
        localY,
    );
    const column = tableCoordinateIndex(
        layout.columnOffsets,
        layout.columnWidths,
        localX,
    );

    if (row === undefined || column === undefined) return undefined;

    const cell = internal._cells[row]?.[column];
    const chunks = internal.content[row]?.[column];
    if (cell === undefined || chunks === undefined || chunks === null) {
        return undefined;
    }

    const cellX = localX
        - (layout.columnOffsets[column]! + 1 + internal._cellPaddingX);
    const cellY = localY
        - (layout.rowOffsets[row]! + 1 + internal._cellPaddingY);
    const line = Math.floor(cellY);
    const lineStart = cell.textBufferView.lineInfo.lineStartCols[line];
    const lineWidth = cell.textBufferView.lineInfo.lineWidthCols[line];
    if (lineStart === undefined || lineWidth === undefined) return undefined;
    if (cellX < 0 || cellX >= lineWidth) return undefined;

    const displayOffset = lineStart + cellX;
    let chunkStart = 0;
    for (const chunk of chunks) {
        const chunkEnd = chunkStart + displayWidth(chunk.text);
        if (
            chunk.link !== undefined
            && displayOffset >= chunkStart
            && displayOffset < chunkEnd
        ) {
            return chunk.link.url;
        }
        chunkStart = chunkEnd;
    }
    return undefined;
}

function tableCoordinateIndex(
    offsets: readonly number[],
    sizes: readonly number[],
    coordinate: number,
): number | undefined {
    for (let index = 0; index < sizes.length; index += 1) {
        const start = offsets[index]! + 1;
        const end = start + sizes[index]! - 1;
        if (coordinate >= start && coordinate <= end) return index;
    }
    return undefined;
}

function markdownDescendants(
    markdown: MarkdownRenderable,
): Array<CodeRenderable | TextTableRenderable> {
    const result: Array<CodeRenderable | TextTableRenderable> = [];
    const visit = (node: { getChildren(): unknown[] }): void => {
        for (const child of node.getChildren()) {
            if (child instanceof CodeRenderable || child instanceof TextTableRenderable) {
                result.push(child);
            }
            if (isRenderableWithChildren(child)) visit(child);
        }
    };
    visit(markdown);
    return result;
}

function isRenderableWithChildren(
    value: unknown,
): value is { getChildren(): unknown[] } {
    return typeof value === "object"
        && value !== null
        && "getChildren" in value
        && typeof value.getChildren === "function";
}

function linkRegions(content: string, renderedText: string, knownFiles: ReadonlySet<string> | undefined): LinkRegion[] {
    const targets: LinkTarget[] = [];
    collectLinkTargets(Lexer.lex(content), targets);

    const regions: LinkRegion[] = [];
    let searchFrom = 0;
    for (const target of targets) {
        const hrefIndex = renderedText.indexOf(target.href, searchFrom);
        if (hrefIndex === -1) continue;

        const labelIndex = target.label.length === 0
            ? -1
            : renderedText.lastIndexOf(target.label, hrefIndex - target.label.length);
        const start = labelIndex >= searchFrom ? labelIndex : hrefIndex;
        regions.push({
            start,
            end: hrefIndex + target.href.length,
            href: target.href,
        });
        searchFrom = hrefIndex + target.href.length;
    }
    const additional = knownFiles === undefined
        ? bareLinkRegions(renderedText)
        : [
            ...bareLinkRegions(renderedText),
            ...sourceReferenceRegions(renderedText, content).filter((region) => knownFiles.has(region.href)),
        ];
    for (const region of additional) {
        if (!regions.some((existing) => region.start < existing.end && existing.start < region.end)) {
            regions.push(region);
        }
    }
    return regions;
}

function sourceReferencePath(visible: string, spaces: boolean): string | undefined {
    const path = visible.replace(/(?::\d+(?::\d+)?(?:-\d+(?::\d+)?)?|#L\d+(?:-L?\d+)?)$/i, "");
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path) || path !== path.trim()) return undefined;
    const pattern = spaces
        ? /^(?:~\/|\/|\.{1,2}\/)?[\p{L}\p{N}_@. ~-]+(?:\/[\p{L}\p{N}_@. ~-]+)*$/u
        : /^(?:~\/|\/|\.{1,2}\/)?[\p{L}\p{N}_@.~-]+(?:\/[\p{L}\p{N}_@.~-]+)*$/u;
    if (!pattern.test(path)) return undefined;
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (!/\.[a-z\d]{1,16}$/i.test(name) && !/^(?:makefile|dockerfile)$/i.test(name)) return undefined;
    if (!path.includes("/") && /^v?\d+(?:\.\d+)+$/i.test(name)) return undefined;
    return path;
}

function spacedCodeRegions(content: string, text: string): LinkRegion[] {
    const regions: LinkRegion[] = [];
    let cursor = 0;
    let visited = 0;
    const walk = (tokens: readonly unknown[]): boolean => {
        for (const token of tokens) {
            if (++visited > 4096 || regions.length >= TUI_MARKDOWN_REFERENCE_LIMIT) return false;
            if (!isObject(token)) continue;
            if (token.type === "code") continue;
            if (Array.isArray(token.tokens)) {
                if (!walk(token.tokens)) return false;
                if (token.type === "link" && typeof token.href === "string") {
                    const suffix = ` (${token.href})`;
                    if (text.startsWith(suffix, cursor)) cursor += suffix.length;
                }
                continue;
            }
            if (Array.isArray(token.items)) {
                if (!walk(token.items)) return false;
                continue;
            }
            if (token.type !== "text" && token.type !== "codespan") continue;
            if (typeof token.text !== "string" || token.text.length === 0) continue;
            const visible = token.type === "text" ? decodeMarkdownEntities(token.text) : token.text;
            const start = text.indexOf(visible, cursor);
            if (start === -1) return false;
            cursor = start + visible.length;
            if (token.type === "codespan" && visible.includes(" ")) {
                const href = sourceReferencePath(visible, true);
                if (href !== undefined) regions.push({ start, end: cursor, href });
            }
        }
        return true;
    };
    walk(Lexer.lex(content.slice(0, TUI_MARKDOWN_SCAN_LIMIT)));
    return regions;
}

function sourceReferenceRegions(text: string, content: string): LinkRegion[] {
    const input = text.slice(0, TUI_MARKDOWN_SCAN_LIMIT);
    const regions = content.includes("`") ? spacedCodeRegions(content, input) : [];
    const reserved = [...regions];
    const tokens = /[^\s`<>"'()[\]{},;]+/gu;
    for (const match of input.matchAll(tokens)) {
        const visible = match[0].replace(/^[*]+|[.,!?*]+$/g, "");
        const path = sourceReferencePath(visible, false);
        if (path === undefined) continue;
        const start = match.index + match[0].indexOf(visible);
        const end = start + visible.length;
        if (reserved.some((item) => start < item.end && item.start < end)) continue;
        const before = input.slice(Math.max(0, start - 1024), start);
        const fragment = /(?:^|\s)([^\s]+)\s+$/u.exec(before)?.[1]?.replace(/[.,!?]+$/g, "");
        if (fragment?.includes("/") && !/^[a-z][a-z\d+.-]*:/i.test(fragment)
            && sourceReferencePath(fragment, false) === undefined) continue;
        regions.push({ start, end, href: path });
        if (regions.length >= TUI_MARKDOWN_REFERENCE_LIMIT) break;
    }
    return regions.sort((left, right) => left.start - right.start);
}

const decoratedSourceChunks = new WeakMap<CodeRenderable, NonNullable<CodeRenderable["onChunks"]>>();

const knownSourceFilesByCode = new WeakMap<CodeRenderable, Set<string>>();

function knownSourceFiles(code: CodeRenderable): Set<string> {
    let known = knownSourceFilesByCode.get(code);
    if (known === undefined) {
        known = new Set<string>();
        knownSourceFilesByCode.set(code, known);
    }
    return known;
}

async function existingSourceRegions(
    code: CodeRenderable,
    candidates: readonly LinkRegion[],
    isLocalFile: TuiLocalFileCheck,
): Promise<LinkRegion[]> {
    const known = knownSourceFiles(code);
    const unchecked = new Set(candidates.map((region) => region.href).filter((path) => !known.has(path)));
    await Promise.all([...unchecked].map(async (path) => {
        if (await isLocalFile(path)) known.add(path);
    }));
    return candidates.filter((region) => known.has(region.href));
}

function decorateSourceReferences(code: CodeRenderable, isLocalFile: TuiLocalFileCheck): void {
    const previous = code.onChunks;
    if (previous === undefined || decoratedSourceChunks.get(code) === previous) return;
    const decorated: NonNullable<CodeRenderable["onChunks"]> = async (chunks, context) => {
        const linked = await previous(chunks, context) ?? chunks;
        const prefix: string[] = [];
        let size = 0;
        for (const chunk of linked) {
            const part = chunk.text.slice(0, TUI_MARKDOWN_SCAN_LIMIT - size);
            prefix.push(part);
            size += part.length;
            if (size >= TUI_MARKDOWN_SCAN_LIMIT) break;
        }
        const text = prefix.join("");
        let offset = 0;
        const occupied: LinkRegion[] = [];
        for (const chunk of linked) {
            if (offset >= text.length) break;
            if (chunk.link !== undefined) occupied.push({ start: offset, end: offset + chunk.text.length, href: chunk.link.url });
            offset += chunk.text.length;
        }
        const candidates = sourceReferenceRegions(text, context.content).filter((region) =>
            !occupied.some((link) => region.start < link.end && link.start < region.end));
        const regions = await existingSourceRegions(code, candidates, isLocalFile);
        if (regions.length === 0) return linked;
        const result: TextChunk[] = [];
        offset = 0;
        for (const chunk of linked) {
            const chunkEnd = offset + chunk.text.length;
            let cursor = offset;
            for (const region of regions) {
                if (region.end <= cursor || region.start >= chunkEnd) continue;
                const start = Math.max(cursor, region.start);
                const end = Math.min(chunkEnd, region.end);
                if (start > cursor) result.push({ ...chunk, text: chunk.text.slice(cursor - offset, start - offset) });
                result.push({ ...chunk, text: chunk.text.slice(start - offset, end - offset), attributes: (chunk.attributes ?? 0) | TextAttributes.UNDERLINE });
                cursor = end;
            }
            if (cursor < chunkEnd) result.push({ ...chunk, text: chunk.text.slice(cursor - offset) });
            offset = chunkEnd;
        }
        return result;
    };
    decoratedSourceChunks.set(code, decorated);
    code.onChunks = decorated;
}

// A trailing sentence mark is prose, not part of the address.
const BARE_LINK = /(?:https?|file|obsidian):\/\/[^\s<>"'`]+/g;
const TRAILING_PROSE = /[.,;:!?)\]]+$/;

function bareLinkRegions(text: string): LinkRegion[] {
    const regions: LinkRegion[] = [];
    for (const match of text.matchAll(BARE_LINK)) {
        const href = match[0].replace(TRAILING_PROSE, "");
        regions.push({ start: match.index, end: match.index + href.length, href });
    }
    return regions;
}

function collectLinkTargets(tokens: readonly unknown[], targets: LinkTarget[]): void {
    for (const token of tokens) {
        if (!isObject(token)) continue;

        if (typeof token.href === "string") {
            targets.push({
                href: token.href,
                label: visibleInlineText(token.tokens, token.text),
            });
        }

        for (const value of Object.values(token)) {
            if (Array.isArray(value)) collectLinkTargets(value, targets);
        }
    }
}

function visibleInlineText(tokens: unknown, fallback: unknown): string {
    if (Array.isArray(tokens)) {
        return tokens.map((token) => visibleInlineToken(token)).join("");
    }
    return typeof fallback === "string" ? decodeMarkdownEntities(fallback) : "";
}

function visibleInlineToken(value: unknown): string {
    if (!isObject(value)) return "";
    if (value.type === "br") return "\n";
    if (Array.isArray(value.tokens)) {
        return value.tokens.map((token) => visibleInlineToken(token)).join("");
    }
    if (typeof value.text === "string") return decodeMarkdownEntities(value.text);
    return "";
}

function decodeMarkdownEntities(value: string): string {
    let decoded = "";
    const parser = new Parser(
        { ontext: (text) => { decoded += text; } },
        { decodeEntities: true },
    );
    parser.end(value.replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
    return decoded;
}

function displayWidth(value: string): number {
    let width = 0;
    for (const character of value) {
        width += character === "\n" ? 1 : Bun.stringWidth(character);
    }
    return width;
}

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null;
}
