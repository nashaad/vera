import { GFM, parser } from "@lezer/markdown";

const TEXT_LIMIT = 1024 * 1024;
const IMAGE_LIMIT = 10 * 1024 * 1024;
const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp|svg)$/i;

export interface ImportImage {
    readonly path: string;
    readonly file: File;
}

export interface ImportFiles {
    readonly name: string;
    readonly sourcePath: string;
    readonly text: string;
    readonly textSize: number;
    readonly images: readonly ImportImage[];
}

export function markdownFiles(files: readonly File[]): readonly File[] {
    return files.filter(file => /\.md$/i.test(file.name));
}

export async function prepareImport(markdown: File, files: readonly File[], folder: boolean): Promise<ImportFiles> {
    if (!/\.md$/i.test(markdown.name)) throw new Error("Choose a Markdown file ending in .md.");
    if (markdown.size > TEXT_LIMIT) throw new Error("The Markdown file exceeds the 1 MiB text limit.");
    let text: string;
    try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await markdown.arrayBuffer());
    } catch {
        throw new Error("The Markdown file must be valid UTF-8.");
    }
    const selectedPath = folder ? relativePath(markdown) : markdown.name;
    if (!selectedPath) throw new Error("The folder picker did not provide relative paths.");
    const directory = selectedPath.split("/").slice(0, -1);
    const wanted = new Map<string, string[]>();
    for (const path of imageReferences(text)) {
        const relative = relativeFile(path);
        if (relative === undefined || !IMAGE_NAME.test(relative)) continue;
        const target = resolvePath(directory, relative, folder);
        if (target === undefined) continue;
        const paths = wanted.get(target) ?? [];
        paths.push(path);
        wanted.set(target, paths);
    }
    const images: ImportImage[] = [];
    for (const file of files) {
        const paths = wanted.get(folder ? relativePath(file) : file.name);
        if (paths === undefined) continue;
        if (file.size > IMAGE_LIMIT) throw new Error(`Image ${file.name} exceeds the 10 MiB image limit.`);
        for (const path of paths) images.push({ path, file });
        wanted.delete(folder ? relativePath(file) : file.name);
    }
    const sourcePath = folder ? selectedPath.split("/").slice(1).join("/") : markdown.name;
    return { name: markdown.name, sourcePath, text, textSize: markdown.size, images };
}

export function relativePath(file: File): string {
    return (file as File & { readonly webkitRelativePath?: string }).webkitRelativePath ?? "";
}

export function imageReferences(text: string): readonly string[] {
    const tree = parser.configure(GFM).parse(text);
    const definitions = new Map<string, string>();
    const refs: string[] = [];
    const label = (value: string): string => unescapeMarkdown(value).trim().replace(/\s+/g, " ").toLowerCase();
    tree.iterate({
        enter(node) {
            if (node.name !== "LinkReference") return;
            const name = node.node.getChild("LinkLabel");
            const url = node.node.getChild("URL");
            if (name === null || url === null) return;
            const key = label(text.slice(name.from + 1, name.to - 1));
            if (!definitions.has(key)) definitions.set(key, destination(text.slice(url.from, url.to)));
        },
    });
    tree.iterate({
        enter(node) {
            if (node.name !== "Image") return;
            const source = text.slice(node.from, node.to);
            const wiki = /^!\[\[([^\]\r\n]+)\]\]$/.exec(source);
            if (wiki?.[1]) {
                const path = wiki[1].split("|")[0]?.trim();
                if (path) refs.push(path);
                return false;
            }
            const url = node.node.getChild("URL");
            if (url !== null) {
                refs.push(destination(text.slice(url.from, url.to)));
                return false;
            }
            const marks = node.node.getChildren("LinkMark");
            const close = marks.find(mark => text.slice(mark.from, mark.to) === "]");
            if (close === undefined) return false;
            const reference = node.node.getChild("LinkLabel");
            const explicit = reference === null ? "" : text.slice(reference.from + 1, reference.to - 1);
            const name = explicit || text.slice(node.from + 2, close.from);
            const target = definitions.get(label(name));
            if (target !== undefined) refs.push(target);
            return false;
        },
    });
    return [...new Set(refs)];
}

function destination(value: string): string {
    const inner = value.startsWith("<") && value.endsWith(">") ? value.slice(1, -1) : value;
    return unescapeMarkdown(inner);
}

function unescapeMarkdown(value: string): string {
    return value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1");
}

function relativeFile(path: string): string | undefined {
    if (!path || /^(?:[a-z][a-z\d+.-]*:|\/|#)/i.test(path)) return undefined;
    const pathname = path.split(/[?#]/, 1)[0];
    if (!pathname) return undefined;
    try {
        const decoded = decodeURIComponent(pathname);
        return decoded.includes("\0") || decoded.includes("\\") ? undefined : decoded;
    } catch {
        return undefined;
    }
}

function resolvePath(directory: readonly string[], relative: string, folder: boolean): string | undefined {
    const parts = [...directory];
    const minimum = folder ? 1 : 0;
    for (const part of relative.split("/")) {
        if (!part || part === ".") continue;
        if (part === "..") {
            if (parts.length <= minimum) return undefined;
            parts.pop();
        } else {
            parts.push(part);
        }
    }
    return parts.join("/");
}
