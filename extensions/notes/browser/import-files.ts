import { imageReferences } from "../image-references.ts";
import { MAX_IMAGE_BYTES, MAX_IMAGE_PATH_BYTES, MAX_NOTE_BYTES, MAX_UPLOAD_IMAGES, MAX_UPLOAD_IMAGE_BYTES } from "../limits.ts";
import { PortableFilePaths } from "../portable-paths.ts";

export { imageReferences } from "../image-references.ts";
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
    if (markdown.size > MAX_NOTE_BYTES) throw new Error("The Markdown file exceeds the 1 MiB text limit.");
    let text: string;
    try {
        text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await markdown.arrayBuffer());
    } catch {
        throw new Error("The Markdown file must be valid UTF-8.");
    }
    const selectedPath = folder ? relativePath(markdown) : markdown.name;
    if (!selectedPath) throw new Error("The folder picker did not provide relative paths.");
    const sourcePath = folder ? selectedPath.split("/").slice(1).join("/") : markdown.name;
    if (new TextEncoder().encode(sourcePath).length > MAX_IMAGE_PATH_BYTES) throw new Error("A file path exceeds 1,024 UTF-8 bytes.");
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
    const portablePaths = new PortableFilePaths();
    portablePaths.add(selectedPath);
    const selected = new Set<string>();
    let imageBytes = 0;
    for (const file of files) {
        const filePath = folder ? relativePath(file) : file.name;
        const paths = wanted.get(filePath);
        if (paths === undefined) continue;
        if (selected.has(filePath) || !portablePaths.add(filePath)) throw new Error("duplicate upload path");
        selected.add(filePath);
        if (file.size > MAX_IMAGE_BYTES) throw new Error(`Image ${file.name} exceeds the 10 MiB image limit.`);
        const exportPath = folder ? filePath.split("/").slice(1).join("/") : filePath;
        if (new TextEncoder().encode(exportPath).length > MAX_IMAGE_PATH_BYTES) throw new Error("A file path exceeds 1,024 UTF-8 bytes.");
        if (exportPath.split("/").slice(0, -1).some(part => part.normalize("NFC").toLowerCase().endsWith(".md"))) {
            throw new Error("An image path contains a Markdown directory.");
        }
        for (const path of paths) {
            if (new TextEncoder().encode(path).length > MAX_IMAGE_PATH_BYTES) throw new Error("A file path exceeds 1,024 UTF-8 bytes.");
            images.push({ path, file });
            imageBytes += file.size;
            if (images.length > MAX_UPLOAD_IMAGES) throw new Error("An upload can include at most 200 images.");
            if (imageBytes > MAX_UPLOAD_IMAGE_BYTES) throw new Error("Upload images exceed the 128 MiB limit.");
        }
    }
    return { name: markdown.name, sourcePath, text, textSize: markdown.size, images };
}

export function relativePath(file: File): string {
    return (file as File & { readonly webkitRelativePath?: string }).webkitRelativePath ?? "";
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
