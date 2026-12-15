// Ollama and omlx marks from @lobehub/icons-static-svg (MIT). Other logos come from models.dev (MIT), each in its own file loaded when first shown. Unknown or custom providers get a letter.
import { createElement, useEffect, useState, type ReactNode } from "react";

import { PROVIDER_LOGOS } from "./provider-logos/index.ts";

type Mark = readonly string[];

const MARKS: Readonly<Record<string, Mark>> = {
    ollama: ["M7.905 1.09c.216.085.411.225.588.41.295.306.544.744.734 1.263.191.522.315 1.1.362 1.68a5.054 5.054 0 012.049-.636l.051-.004c.87-.07 1.73.087 2.48.474.101.053.2.11.297.17.05-.569.172-1.134.36-1.644.19-.52.439-.957.733-1.264a1.67 1.67 0 01.589-.41c.257-.1.53-.118.796-.042.401.114.745.368 1.016.737.248.337.434.769.561 1.287.23.934.27 2.163.115 3.645l.053.04.026.019c.757.576 1.284 1.397 1.563 2.35.435 1.487.216 3.155-.534 4.088l-.018.021.002.003c.417.762.67 1.567.724 2.4l.002.03c.064 1.065-.2 2.137-.814 3.19l-.007.01.01.024c.472 1.157.62 2.322.438 3.486l-.006.039a.651.651 0 01-.747.536.648.648 0 01-.54-.742c.167-1.033.01-2.069-.48-3.123a.643.643 0 01.04-.617l.004-.006c.604-.924.854-1.83.8-2.72-.046-.779-.325-1.544-.8-2.273a.644.644 0 01.18-.886l.009-.006c.243-.159.467-.565.58-1.12a4.229 4.229 0 00-.095-1.974c-.205-.7-.58-1.284-1.105-1.683-.595-.454-1.383-.673-2.38-.61a.653.653 0 01-.632-.371c-.314-.665-.772-1.141-1.343-1.436a3.288 3.288 0 00-1.772-.332c-1.245.099-2.343.801-2.67 1.686a.652.652 0 01-.61.425c-1.067.002-1.893.252-2.497.703-.522.39-.878.935-1.066 1.588a4.07 4.07 0 00-.068 1.886c.112.558.331 1.02.582 1.269l.008.007c.212.207.257.53.109.785-.36.622-.629 1.549-.673 2.44-.05 1.018.186 1.902.719 2.536l.016.019a.643.643 0 01.095.69c-.576 1.236-.753 2.252-.562 3.052a.652.652 0 01-1.269.298c-.243-1.018-.078-2.184.473-3.498l.014-.035-.008-.012a4.339 4.339 0 01-.598-1.309l-.005-.019a5.764 5.764 0 01-.177-1.785c.044-.91.278-1.842.622-2.59l.012-.026-.002-.002c-.293-.418-.51-.953-.63-1.545l-.005-.024a5.352 5.352 0 01.093-2.49c.262-.915.777-1.701 1.536-2.269.06-.045.123-.09.186-.132-.159-1.493-.119-2.73.112-3.67.127-.518.314-.95.562-1.287.27-.368.614-.622 1.015-.737.266-.076.54-.059.797.042zm4.116 9.09c.936 0 1.8.313 2.446.855.63.527 1.005 1.235 1.005 1.94 0 .888-.406 1.58-1.133 2.022-.62.375-1.451.557-2.403.557-1.009 0-1.871-.259-2.493-.734-.617-.47-.963-1.13-.963-1.845 0-.707.398-1.417 1.056-1.946.668-.537 1.55-.849 2.485-.849zm0 .896a3.07 3.07 0 00-1.916.65c-.461.37-.722.835-.722 1.25 0 .428.21.829.61 1.134.455.347 1.124.548 1.943.548.799 0 1.473-.147 1.932-.426.463-.28.7-.686.7-1.257 0-.423-.246-.89-.683-1.256-.484-.405-1.14-.643-1.864-.643zm.662 1.21l.004.004c.12.151.095.37-.056.49l-.292.23v.446a.375.375 0 01-.376.373.375.375 0 01-.376-.373v-.46l-.271-.218a.347.347 0 01-.052-.49.353.353 0 01.494-.051l.215.172.22-.174a.353.353 0 01.49.051zm-5.04-1.919c.478 0 .867.39.867.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zm8.706 0c.48 0 .868.39.868.871a.87.87 0 01-.868.871.87.87 0 01-.867-.87.87.87 0 01.867-.872zM7.44 2.3l-.003.002a.659.659 0 00-.285.238l-.005.006c-.138.189-.258.467-.348.832-.17.692-.216 1.631-.124 2.782.43-.128.899-.208 1.404-.237l.01-.001.019-.034c.046-.082.095-.161.148-.239.123-.771.022-1.692-.253-2.444-.134-.364-.297-.65-.453-.813a.628.628 0 00-.107-.09L7.44 2.3zm9.174.04l-.002.001a.628.628 0 00-.107.09c-.156.163-.32.45-.453.814-.29.794-.387 1.776-.23 2.572l.058.097.008.014h.03a5.184 5.184 0 011.466.212c.086-1.124.038-2.043-.128-2.722-.09-.365-.21-.643-.349-.832l-.004-.006a.659.659 0 00-.285-.239h-.004z"],
    omlx: ["M11.208 1.722c-2.01.188-3.788.997-5.202 2.37-.966.935-1.64 2.063-2.06 3.445-.231.762-.33 1.354-.497 2.973-.325 3.19-.572 4.549-1.207 6.683-.503 1.696-1.335 3.729-2.07 5.064-.093.168-.172.337-.172.366 0 .038.246.053.803.053h.808l.394-.81c.828-1.676 1.493-3.56 2.01-5.66.36-1.48.537-2.564.764-4.732.256-2.41.355-3.021.601-3.782.798-2.443 2.808-4.144 5.4-4.582.763-.126 1.916-.126 2.68 0a7.6 7.6 0 0 1 3.054 1.243c.222.154.75.607 1.168 1.007.424.395.877.795 1.005.881.522.347 1.537.723 2.439.897l.157.033-.423.26a6.7 6.7 0 0 0-1.316 1.022c-.458.438-.704.742-.94 1.17-.518.92-.641 1.957-.37 3.002.143.554.399 1.152 1.069 2.486 1.153 2.313 1.69 3.706 2.025 5.257.177.829.236 1.214.28 1.836l.035.472H23.2l-.02-.135c-.01-.072-.03-.318-.044-.545-.07-1.05-.468-2.698-.99-4.09-.4-1.06-.813-1.961-1.789-3.903-.591-1.18-.724-1.542-.793-2.134-.187-1.629.995-2.992 3.774-4.365q.967-.47.522-.882c-.162-.15-.424-.226-1.419-.424-.872-.173-1.35-.294-1.823-.467-.69-.25-.936-.424-1.857-1.301-.69-.66-.995-.91-1.478-1.224-1.862-1.204-3.853-1.691-6.075-1.484m3.819 4.616a1.33 1.33 0 0 0-.76.477c-.201.274-.24.761-.088 1.05.143.27.325.443.591.564.754.332 1.592-.178 1.602-.978a1.13 1.13 0 0 0-1.345-1.113M9.78 15.974c-.335.15-.345.193-.326 1.306.005.549-.01 1.17-.044 1.397-.197 1.479-.61 2.674-1.256 3.633a6 6 0 0 0-.222.347c0 .01.39.019.867.019h.862l.266-.545c.577-1.19.897-2.466.99-3.912.035-.607-.044-1.537-.157-1.802-.128-.303-.424-.535-.67-.535a1 1 0 0 0-.31.092"],
};

type LogoShape = readonly [tag: string, attributes: Readonly<Record<string, string>>, children?: readonly LogoShape[]];

interface ModelsDevLogo {
    readonly viewBox: string;
    readonly fill?: string;
    readonly shapes: readonly LogoShape[];
}

const TAGS: ReadonlySet<string> = new Set(["svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon"]);

const ALIASES: Readonly<Record<string, string>> = {
    "openai-codex": "openai",
};

const loaded = new Map<string, ModelsDevLogo>();

function useLogo(id: string): ModelsDevLogo | undefined {
    const [, setShown] = useState<string>();
    useEffect(() => {
        if (!Object.hasOwn(PROVIDER_LOGOS, id)) return;
        if (loaded.has(id)) {
            setShown(id);
            return;
        }
        let live = true;
        // A logo that fails to load leaves the letter in place.
        void PROVIDER_LOGOS[id]?.().then((module) => {
            loaded.set(id, module.default as ModelsDevLogo);
            if (live) setShown(id);
        }, () => undefined);
        return () => {
            live = false;
        };
    }, [id]);
    return loaded.get(id);
}

function renderShapes(shapes: readonly LogoShape[]): ReactNode[] {
    return shapes.map(([tag, attributes, children], index) => {
        if (!TAGS.has(tag)) return null;
        return createElement(tag, { key: index, ...reactAttributes(attributes) }, children === undefined ? undefined : renderShapes(children));
    });
}

function reactAttributes(attributes: Readonly<Record<string, string>>): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [name, value] of Object.entries(attributes)) {
        out[name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] = value;
    }
    return out;
}

export function ProviderLogo({ provider, name, className }: { readonly provider: string; readonly name: string; readonly className?: string }) {
    const id = ALIASES[provider] ?? provider;
    const logo = useLogo(id);
    const mark = Object.hasOwn(MARKS, id) ? MARKS[id] : undefined;
    const letter = name.trim().charAt(0).toUpperCase() || "?";
    const picture = mark !== undefined ? (
        <svg viewBox="0 0 24 24" fill="currentColor" focusable="false">
            {mark.map((path, index) => <path key={index} d={path} />)}
        </svg>
    ) : logo !== undefined ? (
        <svg viewBox={logo.viewBox} fill={logo.fill ?? "currentColor"} focusable="false">
            {renderShapes(logo.shapes)}
        </svg>
    ) : undefined;
    return (
        <span className={`provider-logo${className === undefined ? "" : ` ${className}`}`} data-letter={picture === undefined ? "true" : undefined} aria-hidden="true">
            {picture ?? letter}
        </span>
    );
}
