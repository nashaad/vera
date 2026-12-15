import { ElementType, parseDocument } from "htmlparser2";

export const LOGO_MAX_BYTES = 16384;

export type LogoShape = readonly [tag: string, attributes: Readonly<Record<string, string>>, children?: readonly LogoShape[]];

export interface ProviderLogo {
    readonly viewBox: string;
    readonly fill?: string;
    readonly shapes: readonly LogoShape[];
}

export type LogoRejection =
    | "over-size"
    | "unparseable"
    | "default-picture"
    | "no-viewbox"
    | "root"
    | "empty"
    | "tag"
    | "attribute"
    | "url"
    | "colour"
    | "text";

export type LogoResult = { readonly ok: true; readonly logo: ProviderLogo } | { readonly ok: false; readonly reason: LogoRejection };

type Document = ReturnType<typeof parseDocument>;
type ChildNode = Document["children"][number];
type Element = Extract<ChildNode, { readonly attribs: unknown }>;

const TAGS = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);
const ROOT_DROPPED = new Set(["xmlns", "width", "height", "role", "aria-label", "version", "class", "id"]);
const GEOMETRY = ["d", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r", "rx", "ry", "width", "height", "points", "viewBox"];
const PAINT = ["transform", "fill", "fill-rule", "fill-opacity", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "stroke-opacity", "stroke-dasharray", "stroke-dashoffset", "opacity", "clip-rule", "shape-rendering"];
const ALLOWED = new Set([...GEOMETRY, ...PAINT]);
const COLOUR = new Set(["fill", "stroke"]);

class Rejected extends Error {
    constructor(readonly reason: LogoRejection) {
        super(reason);
    }
}

function reject(reason: LogoRejection): never {
    throw new Rejected(reason);
}

export function convertProviderLogo(source: string, defaultPicture: string): LogoResult {
    if (Buffer.byteLength(source, "utf8") > LOGO_MAX_BYTES) return { ok: false, reason: "over-size" };
    if (source === defaultPicture) return { ok: false, reason: "default-picture" };
    try {
        return { ok: true, logo: convert(source) };
    } catch (error) {
        if (error instanceof Rejected) return { ok: false, reason: error.reason };
        throw error;
    }
}

function convert(source: string): ProviderLogo {
    const document = parseDocument(source, { xmlMode: true, decodeEntities: true });
    let root: Element | undefined;
    for (const node of document.children) {
        if (node.type === ElementType.Tag) {
            if (root !== undefined || node.name !== "svg") reject("root");
            root = node;
        } else {
            checkLeaf(node);
        }
    }
    if (root === undefined) reject("root");
    const viewBox = rootViewBox(root.attribs);
    const fill = rootFill(root.attribs);
    const shapes = shapesOf(root);
    if (shapes.length === 0) reject("empty");
    return fill === undefined ? { viewBox, shapes } : { viewBox, fill, shapes };
}

function rootViewBox(attribs: Readonly<Record<string, string>>): string {
    const viewBox = attribs.viewBox;
    if (viewBox === undefined) reject("no-viewbox");
    return viewBox;
}

function rootFill(attribs: Readonly<Record<string, string>>): string | undefined {
    let fill: string | undefined;
    for (const [name, value] of Object.entries(attribs)) {
        if (ROOT_DROPPED.has(name) || name === "viewBox") continue;
        if (name !== "fill") reject("attribute");
        checkValue(value);
        fill = colourOrReject(value);
    }
    return fill;
}

function shapesOf(parent: Element): LogoShape[] {
    const shapes: LogoShape[] = [];
    for (const node of parent.children) {
        if (node.type !== ElementType.Tag) {
            checkLeaf(node);
        } else if (node.name !== "title") {
            shapes.push(shapeOf(node));
        }
    }
    return shapes;
}

function shapeOf(element: Element): LogoShape {
    if (!TAGS.has(element.name)) reject("tag");
    const attributes = attributesOf(element.attribs);
    const children = shapesOf(element);
    return children.length === 0 ? [element.name, attributes] : [element.name, attributes, children];
}

function attributesOf(attribs: Readonly<Record<string, string>>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(attribs)) {
        checkValue(value);
        // Nothing can refer to an id: url() values and <use> are both rejected.
        if (name === "id") continue;
        if (!ALLOWED.has(name)) reject("attribute");
        out[name] = COLOUR.has(name) ? colourOrReject(value) : value;
    }
    return out;
}

function checkValue(value: string): void {
    if (/url\(/i.test(value)) reject("url");
}

function checkLeaf(node: ChildNode): void {
    if (node.type === ElementType.Comment) return;
    if (node.type === ElementType.Directive && node.data.startsWith("?xml")) return;
    if (node.type === ElementType.Text && node.data.trim() === "") return;
    if (node.type === ElementType.Text || node.type === ElementType.CDATA) reject("text");
    reject("unparseable");
}

function colour(value: string): string | undefined {
    const normalised = value.trim().toLowerCase();
    if (normalised === "none") return "none";
    if (normalised === "currentcolor") return "currentColor";
    if (normalised === "black" || normalised === "#000" || normalised === "#000000") return "currentColor";
    return undefined;
}

function colourOrReject(value: string): string {
    return colour(value) ?? reject("colour");
}
