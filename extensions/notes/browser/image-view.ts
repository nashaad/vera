import type { ImageEmbedResolver, ImageResolver } from "@corvines/markdown-editor";
import { wikiImageTarget } from "../link-target.ts";
import type { NotesApi } from "./api.ts";

export function imageUrl(api: NotesApi, id: string, version: () => number): (path: string) => string {
    return path => /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path) ? path : api.imageUrl(id, path, version());
}

export function imageResolver(api: NotesApi, id: string, version: () => number): ImageResolver {
    return (path, alt, load) => {
        const currentVersion = version();
        const wrapper = document.createElement("span");
        wrapper.className = "notes-image";
        const image = document.createElement("img");
        image.className = "cm-md-sized-image";
        image.alt = alt;
        image.hidden = true;
        const missing = document.createElement("span");
        missing.className = "notes-image-missing";
        missing.textContent = `Missing image: ${path}`;
        if (alt && alt !== path) missing.setAttribute("aria-label", `Missing image: ${path}, ${alt}`);
        missing.hidden = !load.failed;
        image.addEventListener("load", () => {
            image.hidden = false;
            missing.hidden = true;
        });
        image.addEventListener("error", () => {
            image.hidden = true;
            missing.hidden = false;
        });
        wrapper.append(image, missing);
        if (!load.failed) {
            image.src = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path) ? path : api.imageUrl(id, path, currentVersion);
        }
        return wrapper;
    };
}

export function imageEmbed(): ImageEmbedResolver {
    return target => {
        const image = wikiImageTarget(target);
        return image ? { src: image.path, alt: image.alt } : null;
    };
}
