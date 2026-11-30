import type { ImageEmbedResolver, ImageResolver } from "../../../packages/notes/src/index.ts";
import { wikiImageTarget } from "../link-target.ts";
import type { NotesApi } from "./api.ts";

export function imageResolver(api: NotesApi, id: string, version: () => number): ImageResolver {
    return (path, alt) => {
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(path)) return null;
        const wrapper = document.createElement("span");
        wrapper.className = "notes-image";
        const image = document.createElement("img");
        image.className = "cm-note-image";
        image.alt = alt;
        image.hidden = true;
        const missing = document.createElement("span");
        missing.className = "notes-image-missing";
        missing.textContent = `Missing image: ${path}`;
        missing.hidden = true;
        image.addEventListener("load", () => {
            image.hidden = false;
            missing.hidden = true;
        });
        image.addEventListener("error", () => {
            image.hidden = true;
            missing.hidden = false;
        });
        wrapper.append(image, missing);
        image.src = api.imageUrl(id, path, version());
        return wrapper;
    };
}

export function imageEmbed(resolve: ImageResolver): ImageEmbedResolver {
    return target => {
        const image = wikiImageTarget(target);
        if (!image) return null;
        const element = resolve(image.path, image.alt);
        if (!element) return null;
        const rendered = element.tagName === "IMG" ? element as HTMLImageElement : element.querySelector("img");
        return rendered ? { element, image: rendered } : null;
    };
}
