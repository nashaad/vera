// Reads the SVG text of a Library preview into a tree of basic shapes.
// Only the elements and attributes listed here survive. Text, styles, links, images and everything else are dropped.
// The result is plain data; the caller turns it into React elements, so no markup string reaches the DOM.

export interface PreviewNode {
    readonly name: string;
    readonly props: Readonly<Record<string, string>>;
    readonly children: PreviewNode[];
}

const ELEMENTS = new Set(["svg", "g", "path", "rect", "ellipse", "circle", "line", "polyline", "polygon"]);
const MAX_TAGS = 2000;
const MAX_DEPTH = 20;
const MAX_LENGTH = 100000;

const NUMBER = /^-?\d*\.?\d+$/;
const NUMBER_LIST = /^[\d\s.,+-]*$/;
const PATH_DATA = /^[MmLlHhVvCcSsQqTtAaZz\d\s.,+-]*$/;
const PAINT = /^(?:none|currentColor|#[0-9a-fA-F]{3,8})$/;
const ROTATE = /^rotate\([\d\s.,+-]+\)$/;
const ASPECT = /^[A-Za-z\s]+$/;
const KEYWORDS = new Set(["round", "butt", "square", "miter", "bevel", "non-scaling-stroke"]);

// Attribute name in the file -> React prop name, and the pattern its value must match.
const ATTRIBUTES: Record<string, { readonly prop: string; readonly allows: (value: string) => boolean }> = {};
function allow(names: string, allows: (value: string) => boolean): void {
    for (const name of names.split(" ")) {
        const prop = name.replace(/-(\w)/g, (_dash, letter: string) => letter.toUpperCase());
        ATTRIBUTES[name] = { prop, allows };
    }
}
allow("x y width height rx ry cx cy r x1 y1 x2 y2 stroke-width stroke-opacity fill-opacity opacity", (value) => NUMBER.test(value));
allow("viewBox points stroke-dasharray", (value) => NUMBER_LIST.test(value));
allow("d", (value) => PATH_DATA.test(value));
allow("fill stroke", (value) => PAINT.test(value));
allow("stroke-linecap stroke-linejoin vector-effect", (value) => KEYWORDS.has(value));
allow("preserveAspectRatio", (value) => ASPECT.test(value));
allow("transform", (value) => ROTATE.test(value));

const TAG = /<(\/?)([A-Za-z][\w:-]*)((?:\s+[\w:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ATTRIBUTE = /([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

function allowedProps(attributeText: string): Record<string, string> {
    const props: Record<string, string> = {};
    for (const match of attributeText.matchAll(ATTRIBUTE)) {
        const rule = Object.hasOwn(ATTRIBUTES, match[1]!) ? ATTRIBUTES[match[1]!]! : undefined;
        const value = match[2] ?? match[3] ?? "";
        if (rule !== undefined && rule.allows(value)) props[rule.prop] = value;
    }
    return props;
}

export function parsePreviewSvg(text: string): PreviewNode | undefined {
    if (text.length > MAX_LENGTH) return undefined;
    let root: PreviewNode | undefined;
    // One entry per open tag. A dropped element is null, and everything inside it is dropped too.
    const open: (PreviewNode | null)[] = [];
    let tags = 0;
    for (const match of text.matchAll(TAG)) {
        const [, closing, name, attributeText, selfClosing] = match;
        tags += 1;
        if (tags > MAX_TAGS) return undefined;
        if (closing === "/") {
            open.pop();
            continue;
        }
        const parent = open.length === 0 ? undefined : open[open.length - 1];
        const isRoot = root === undefined && open.length === 0;
        const kept = ELEMENTS.has(name!) && (isRoot ? name === "svg" : parent !== null && parent !== undefined) && open.length < MAX_DEPTH;
        const node: PreviewNode | null = kept ? { name: name!, props: allowedProps(attributeText!), children: [] } : null;
        if (node !== null) {
            if (isRoot) root = node;
            else parent!.children.push(node);
        }
        if (selfClosing !== "/") open.push(node);
    }
    return root;
}
