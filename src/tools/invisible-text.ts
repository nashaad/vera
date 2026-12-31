// Text a page can hold that a person looking at the page does not see.

// Tag characters, zero-width spaces and operators, bidirectional overrides, and variation selectors where no
// character takes one. Joiners stay: emoji and several scripts need them.
const INVISIBLE_CHARACTERS =
    /[\u{E0000}-\u{E00FF}\u180E\u200B\u2060-\u2064\uFEFF\u202A-\u202E\u2066-\u206F]|(?<!\p{Script=Han})[\u{E0100}-\u{E01EF}]|(?<=[\uFE00-\uFE0F])[\uFE00-\uFE0F]/gu;

// The flags of England, Scotland and Wales are the emoji written with tag characters.
const FLAG_TAGS = ["gbeng", "gbsct", "gbwls"].map((region) =>
    `\u{1F3F4}${[...region].map((letter) => String.fromCodePoint(0xE0000 + letter.charCodeAt(0))).join("")}\u{E007F}`
);
const FLAGS = new RegExp(`(${FLAG_TAGS.join("|")})`, "u");

/** What an element's text inherits from the elements around it. */
export interface TextVisibility {
    readonly zeroSize: boolean;
    readonly invisible: boolean;
}

export const VISIBLE_TEXT: TextVisibility = { zeroSize: false, invisible: false };

export function removeInvisibleCharacters(text: string): string {
    return text.split(FLAGS)
        .map((part) => FLAG_TAGS.includes(part) ? part : part.replace(INVISIBLE_CHARACTERS, ""))
        .join("");
}

/** Whether the element and everything in it is off the page. Reads only its own attributes, not stylesheets. */
export function isRemovedElement(name: string, attribs: Readonly<Record<string, string>>): boolean {
    if (hidesUntilScriptsRun(name)) return false;
    return attribs.hidden !== undefined || stylesOf(attribs).get("display") === "none";
}

/** An element inside a zero-size or invisible one can bring its own text back. */
export function textVisibility(
    around: TextVisibility,
    name: string,
    attribs: Readonly<Record<string, string>>,
): TextVisibility {
    if (attribs.style === undefined || hidesUntilScriptsRun(name)) return around;
    const styles = stylesOf(attribs);
    const visibility = styles.get("visibility");
    return {
        zeroSize: zeroSize(around.zeroSize, styles),
        invisible: visibility === "visible"
            ? false
            : visibility === "hidden" || visibility === "collapse" || around.invisible,
    };
}

function zeroSize(around: boolean, styles: ReadonlyMap<string, string>): boolean {
    const size = styles.get("font-size");
    if (size === undefined) return around && !styles.has("font");
    if (Number.parseFloat(size) === 0) return true;
    // A share of zero is still zero.
    const relative = /%$|(?:^|[^r])em$|^(?:inherit|unset|smaller|larger)$/.test(size);
    return around && relative;
}

// Pages hide the whole body until their script runs, so that says nothing about the text.
function hidesUntilScriptsRun(name: string): boolean {
    return name === "html" || name === "body";
}

// The last declaration of a property wins, unless an earlier one is important and it is not.
function stylesOf(attribs: Readonly<Record<string, string>>): ReadonlyMap<string, string> {
    const styles = new Map<string, string>();
    const important = new Set<string>();
    for (const declaration of withoutComments((attribs.style ?? "").toLowerCase()).split(";")) {
        const colon = declaration.indexOf(":");
        if (colon === -1) continue;
        const property = declaration.slice(0, colon).trim();
        const [value = "", mark] = declaration.slice(colon + 1).split("!");
        const isImportant = mark?.trim() === "important";
        if (important.has(property) && !isImportant) continue;
        if (isImportant) important.add(property);
        styles.set(property, value.trim());
    }
    return styles;
}

function withoutComments(style: string): string {
    let kept = "";
    let position = 0;
    for (;;) {
        const start = style.indexOf("/*", position);
        if (start === -1) return kept + style.slice(position);
        kept += style.slice(position, start);
        const end = style.indexOf("*/", start + 2);
        if (end === -1) return kept;
        position = end + 2;
    }
}
