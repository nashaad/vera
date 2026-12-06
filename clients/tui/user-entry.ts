import { BoxRenderable, TextRenderable } from "@opentui/core";
import type { RenderContext } from "@opentui/core";

import type { TuiTranscriptEntry } from "./state.ts";
import {
    TUI_ACCENT,
    TUI_ELEMENT,
    TUI_MUTED,
    TUI_NOTICE,
    TUI_TEXT,
} from "./state.ts";

interface TuiUserEntryThemeParts {
    readonly grounds: BoxRenderable[];
    readonly accent: TextRenderable[];
    readonly muted: TextRenderable[];
    readonly caret: TextRenderable;
    readonly rule: BoxRenderable;
    readonly text: TextRenderable[];
}

const themeParts = new WeakMap<BoxRenderable, TuiUserEntryThemeParts>();

const markedBands = new WeakSet<BoxRenderable>();

const CARET = "› ";
const USER_PADDING = 1;
const USER_RULE_COLUMNS = 1;

// The transcript row estimate reads these, so a change here moves both.
export const USER_ENTRY_CHROME_ROWS = USER_PADDING * 2;
export const USER_ENTRY_CHROME_COLUMNS = USER_RULE_COLUMNS + USER_PADDING * 2 + CARET.length;

/** The text the band lays out, after any injected prefix is dropped. */
export function tuiUserEntryText(entry: TuiTranscriptEntry): string {
    const injected = entry.kind === "diff" ? 0 : entry.dimmedPrefix ?? 0;
    return injected > 0 && injected < entry.text.length
        ? entry.text.slice(injected)
        : entry.text;
}

export function tuiUserEntryAttachments(entry: TuiTranscriptEntry): readonly string[] {
    return entry.kind === "diff" ? [] : entry.attachments ?? [];
}

export function createTuiUserEntry(
    renderer: RenderContext,
    id: string,
    entry: TuiTranscriptEntry,
    marginTop: number,
    marked = false,
): BoxRenderable {
    const band = new BoxRenderable(renderer, {
        id,
        width: "100%",
        flexDirection: "row",
        backgroundColor: TUI_ELEMENT,
        marginTop,
    });
    const rule = new BoxRenderable(renderer, {
        id: `${id}-rule-column`,
        width: USER_RULE_COLUMNS,
        flexShrink: 0,
        backgroundColor: marked ? TUI_NOTICE : TUI_ELEMENT,
    });
    band.add(rule);
    const body = new BoxRenderable(renderer, {
        id: `${id}-body`,
        flexGrow: 1,
        flexShrink: 1,
        flexDirection: "column",
        backgroundColor: TUI_ELEMENT,
        paddingTop: USER_PADDING,
        paddingBottom: USER_PADDING,
        paddingLeft: USER_PADDING,
        paddingRight: USER_PADDING,
    });
    band.add(body);
    const line = new BoxRenderable(renderer, {
        id: `${id}-line`,
        width: "100%",
        flexDirection: "row",
        backgroundColor: TUI_ELEMENT,
    });
    const caret = new TextRenderable(renderer, {
        id: `${id}-caret`,
        content: CARET,
        fg: TUI_MUTED,
        bg: TUI_ELEMENT,
        flexShrink: 0,
    });
    line.add(caret);
    const text = new TextRenderable(renderer, {
        id: `${id}-text`,
        content: tuiUserEntryText(entry),
        fg: TUI_TEXT,
        bg: TUI_ELEMENT,
        flexGrow: 1,
        wrapMode: "word",
        selectable: true,
    });
    if (entry.kind !== "diff" && entry.forwardedFrom === "project_chat") {
        body.add(new TextRenderable(renderer, {
            id: `${id}-forwarded`,
            content: "Forwarded from project chat",
            fg: TUI_MUTED,
            bg: TUI_ELEMENT,
            selectable: true,
        }));
    }
    const attachments = tuiUserEntryAttachments(entry);
    const chipOnCaretLine = entry.text.length === 0 && attachments.length > 0;
    if (!chipOnCaretLine) line.add(text);
    body.add(line);
    const grounds = [band, body, line];
    const accent: TextRenderable[] = [];
    const muted: TextRenderable[] = [];
    attachments.forEach((name, index) => {
        const chip = new BoxRenderable(renderer, {
            id: `${id}-chip-${index}`,
            marginLeft: chipOnCaretLine && index === 0 ? 0 : 2,
            marginTop: index === 0 && entry.text.length > 0 ? 1 : 0,
            flexDirection: "row",
            backgroundColor: TUI_ELEMENT,
        });
        const label = new TextRenderable(renderer, {
            id: `${id}-chip-${index}-label`,
            content: "Image",
            fg: TUI_ACCENT,
            bg: TUI_ELEMENT,
            selectable: true,
        });
        const attachmentName = new TextRenderable(renderer, {
            id: `${id}-chip-${index}-name`,
            content: ` ${name}`,
            fg: TUI_MUTED,
            bg: TUI_ELEMENT,
            selectable: true,
        });
        chip.add(label);
        chip.add(attachmentName);
        (chipOnCaretLine && index === 0 ? line : body).add(chip);
        grounds.push(chip);
        accent.push(label);
        muted.push(attachmentName);
    });
    themeParts.set(band, { grounds, accent, muted, caret, rule, text: [text] });
    if (marked) markedBands.add(band);
    return band;
}

export function markTuiUserEntry(node: BoxRenderable): boolean {
    const parts = themeParts.get(node);
    if (parts === undefined) return false;
    markedBands.add(node);
    parts.rule.backgroundColor = TUI_NOTICE;
    return true;
}

export function unmarkTuiUserEntry(node: BoxRenderable): void {
    const parts = themeParts.get(node);
    if (parts === undefined) return;
    markedBands.delete(node);
    parts.rule.backgroundColor = TUI_ELEMENT;
}

export function repaintTuiUserEntry(node: BoxRenderable): void {
    const parts = themeParts.get(node);
    if (parts === undefined) return;
    const marked = markedBands.has(node);
    parts.caret.content = CARET;
    parts.caret.fg = TUI_MUTED;
    parts.caret.bg = TUI_ELEMENT;
    for (const ground of parts.grounds) ground.backgroundColor = TUI_ELEMENT;
    parts.rule.backgroundColor = marked ? TUI_NOTICE : TUI_ELEMENT;
    for (const item of parts.accent) {
        item.fg = TUI_ACCENT;
        item.bg = TUI_ELEMENT;
    }
    for (const item of parts.muted) {
        item.fg = TUI_MUTED;
        item.bg = TUI_ELEMENT;
    }
    for (const item of parts.text) {
        item.fg = TUI_TEXT;
        item.bg = TUI_ELEMENT;
    }
}
