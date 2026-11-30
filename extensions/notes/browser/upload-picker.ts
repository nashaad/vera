import { markdownFiles, prepareImport, relativePath, type ImportFiles } from "./import-files.ts";
import { AccessibleMenu } from "./menu.ts";

export const NO_MARKDOWN_MESSAGE = "Choose a .md file to upload.";

export interface UploadPickerOptions {
    readonly menuLabel: string;
    readonly icon?: "more" | "upload";
    readonly filesLabel: string;
    readonly folderLabel: string;
    readonly extraItems?: readonly HTMLButtonElement[];
    readonly upload: (files: ImportFiles) => Promise<void>;
    readonly onCancel?: () => void;
    readonly onError: (error: unknown) => void;
    readonly onPickStart?: () => void;
}

export interface UploadPicker {
    readonly element: HTMLElement;
    destroy(): void;
}

export function uploadPicker(options: UploadPickerOptions): UploadPicker {
    const element = document.createElement("div");
    element.className = "notes-upload-tools";
    const files = document.createElement("input");
    files.type = "file";
    files.multiple = true;
    files.accept = ".md,image/*";
    files.hidden = true;
    const folder = document.createElement("input");
    folder.type = "file";
    folder.multiple = true;
    folder.setAttribute("webkitdirectory", "");
    folder.hidden = true;
    const pick = (input: HTMLInputElement) => { options.onPickStart?.(); input.click(); };
    const pickFiles = button(options.filesLabel, () => pick(files));
    const pickFolder = button(options.folderLabel, () => pick(folder));
    pickFiles.setAttribute("role", "menuitem");
    pickFolder.setAttribute("role", "menuitem");
    const menu = new AccessibleMenu(options.menuLabel, { icon: options.icon });
    menu.menu.append(pickFiles, pickFolder, ...(options.extraItems ?? []));
    const choose = document.createElement("div");
    choose.className = "notes-upload-choice";
    choose.hidden = true;
    element.append(menu.element, files, folder, choose);

    const run = async (markdown: File, selected: readonly File[], fromFolder: boolean): Promise<void> => {
        choose.hidden = true;
        choose.replaceChildren();
        pickFiles.disabled = true;
        pickFolder.disabled = true;
        try {
            await options.upload(await prepareImport(markdown, selected, fromFolder));
        } catch (error) {
            options.onError(error);
        } finally {
            files.value = "";
            folder.value = "";
            pickFiles.disabled = false;
            pickFolder.disabled = false;
        }
    };
    const picked = (input: HTMLInputElement, fromFolder: boolean): void => {
        const selected = Array.from(input.files ?? []);
        if (selected.length === 0) {
            options.onCancel?.();
            return;
        }
        const markdown = markdownFiles(selected);
        if (markdown.length === 0) {
            options.onError(new Error(NO_MARKDOWN_MESSAGE));
            input.value = "";
            return;
        }
        if (markdown.length === 1) {
            void run(markdown[0]!, selected, fromFolder);
            return;
        }
        const label = document.createElement("label");
        label.textContent = "Choose a Markdown file";
        const select = document.createElement("select");
        select.setAttribute("aria-label", "Markdown file to upload");
        for (const [index, file] of markdown.entries()) {
            const option = document.createElement("option");
            option.value = String(index);
            option.textContent = fromFolder ? relativePath(file) : file.name;
            select.append(option);
        }
        label.append(select);
        const confirm = button("Upload selected file", () => {
            const file = markdown[Number(select.value)];
            if (file !== undefined) void run(file, selected, fromFolder);
        });
        const cancel = button("Cancel", () => {
            choose.hidden = true;
            choose.replaceChildren();
            input.value = "";
            options.onCancel?.();
        });
        choose.replaceChildren(label, confirm, cancel);
        choose.hidden = false;
    };
    files.addEventListener("change", () => picked(files, false));
    folder.addEventListener("change", () => picked(folder, true));
    files.addEventListener("cancel", () => options.onCancel?.());
    folder.addEventListener("cancel", () => options.onCancel?.());
    return { element, destroy: () => menu.destroy() };
}

function button(label: string, click: () => void): HTMLButtonElement {
    const element = document.createElement("button");
    element.type = "button";
    element.className = "notes-button";
    element.textContent = label;
    element.addEventListener("click", click);
    return element;
}
