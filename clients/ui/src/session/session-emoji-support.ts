export interface EmojiSkin {
    emoji: string;
    tone?: number;
    version: number;
}

export interface EmojiEntry {
    label: string;
    emoji: string;
    tags?: string[];
    group?: number;
    order?: number;
    version: number;
    skins?: EmojiSkin[];
}

export interface EmojiSupport {
    versions: ReadonlySet<number>;
    unsupportedCombinations: ReadonlySet<string>;
    canDraw: (emoji: string) => boolean;
}

interface VersionSamples {
    single?: string;
    sequence?: string;
    fallback: string;
    singles: number;
    sequences: number;
}

const FLAG = /^\p{Regional_Indicator}{2}$/u;
const TAG = /[\u{e0020}-\u{e007f}]/u;
const TAGS = /[\u{e0020}-\u{e007f}]/gu;
const SKIN = /\p{Emoji_Modifier}/u;
const SKINS = /\p{Emoji_Modifier}/gu;
let cachedSupport: EmojiSupport | undefined;

export function detectEmojiSupport(
    entries: readonly EmojiEntry[],
    canDraw: (emoji: string) => boolean,
    canCombine: (emoji: string) => boolean = canDraw,
): EmojiSupport {
    const samples = new Map<number, VersionSamples>();
    for (const entry of entries) {
        if (entry.order === undefined || entry.group === undefined) continue;
        const sample = samples.get(entry.version) ?? { fallback: entry.emoji, singles: 0, sequences: 0 };
        if (entry.emoji.includes("\u200d")) {
            sample.sequence ??= entry.emoji;
            sample.sequences += 1;
        } else if (Array.from(entry.emoji.replaceAll("\ufe0f", "")).length === 1) {
            sample.single ??= entry.emoji;
            sample.singles += 1;
        }
        samples.set(entry.version, sample);
    }
    for (const entry of entries) {
        for (const skin of entry.skins ?? []) {
            if (!samples.has(skin.version)) samples.set(skin.version, { fallback: skin.emoji, singles: 0, sequences: 0 });
        }
    }
    const versions = new Set<number>();
    for (const [version, sample] of samples) {
        const representative = sample.sequences > sample.singles
            ? sample.sequence ?? sample.single ?? sample.fallback
            : sample.single ?? sample.sequence ?? sample.fallback;
        if (canDraw(representative)) versions.add(version);
    }
    const unsupportedCombinations = new Set<string>();
    const checkCombination = (emoji: string) => {
        if ((FLAG.test(emoji) || TAG.test(emoji) || SKIN.test(emoji) || emoji.includes("\u200d")) && !canCombine(emoji)) unsupportedCombinations.add(emoji);
    };
    for (const entry of entries) {
        if (!versions.has(entry.version)) continue;
        checkCombination(entry.emoji);
        for (const skin of entry.skins ?? []) {
            if (typeof skin.tone === "number" && versions.has(skin.version)) checkCombination(skin.emoji);
        }
    }
    return { versions, unsupportedCombinations, canDraw };
}

export function supportedEmojiEntries(entries: readonly EmojiEntry[], support: EmojiSupport): EmojiEntry[] {
    return entries.filter((entry) => support.versions.has(entry.version) && !support.unsupportedCombinations.has(entry.emoji));
}

export function emojiForTone(entry: EmojiEntry, tone: number, support: EmojiSupport): string {
    const skin = entry.skins?.find((item) => item.tone === tone && support.versions.has(item.version) && !support.unsupportedCombinations.has(item.emoji));
    return skin?.emoji ?? entry.emoji;
}

export function supportedEnteredEmoji(emoji: string, entries: readonly EmojiEntry[], support: EmojiSupport): boolean {
    for (const entry of entries) {
        if (entry.emoji === emoji) return support.versions.has(entry.version) && !support.unsupportedCombinations.has(emoji);
        const skin = entry.skins?.find((item) => item.emoji === emoji);
        if (skin) return support.versions.has(entry.version) && support.versions.has(skin.version) && !support.unsupportedCombinations.has(emoji);
    }
    return support.canDraw(emoji);
}

function canvasEmojiProbe(font: string): { canDraw: (emoji: string) => boolean; canCombine: (emoji: string) => boolean } {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not check emoji support");
    context.font = font;
    context.textBaseline = "top";
    const draw = (emoji: string) => {
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.fillText(emoji, 0, 0);
        return context.getImageData(0, 0, canvas.width, canvas.height).data;
    };
    const different = (first: Uint8ClampedArray, second: Uint8ClampedArray) => {
        for (let index = 0; index < first.length; index += 1) {
            if (first[index] !== second[index]) return true;
        }
        return false;
    };
    const missing = draw("\u{10ffff}");
    const componentWidths = new Map<string, number>();
    const componentWidth = (component: string) => {
        const cached = componentWidths.get(component);
        if (cached !== undefined) return cached;
        const width = context.measureText(component).width;
        componentWidths.set(component, width);
        return width;
    };
    const canCombine = (emoji: string) => {
        if (FLAG.test(emoji)) {
            const individual = Array.from(emoji).reduce((width, letter) => width + componentWidth(letter), 0);
            return context.measureText(emoji).width < individual;
        }
        if (TAG.test(emoji)) return different(draw(emoji), draw(emoji.replaceAll(TAGS, "")));
        if (emoji.includes("\u200d")) return context.measureText(emoji).width < context.measureText(emoji.replaceAll("\u200d", "")).width;
        const unmodified = emoji.replaceAll(SKINS, "");
        if (unmodified !== emoji && unmodified !== "") {
            const modifiers = Array.from(emoji.matchAll(SKINS)).reduce((width, match) => width + componentWidth(match[0]), 0);
            return context.measureText(emoji).width < context.measureText(unmodified).width + modifiers;
        }
        return true;
    };
    const canDraw = (emoji: string) => {
        if (!canCombine(emoji)) return false;
        if (FLAG.test(emoji)) return true;
        return different(draw(emoji), missing);
    };
    return { canDraw, canCombine };
}

export function windowEmojiSupport(entries: readonly EmojiEntry[], font: string): EmojiSupport {
    if (!cachedSupport) {
        const probe = canvasEmojiProbe(font);
        cachedSupport = detectEmojiSupport(entries, probe.canDraw, probe.canCombine);
    }
    return cachedSupport;
}
