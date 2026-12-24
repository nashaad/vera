import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";

import { ItemIcon } from "./ItemIcon.tsx";

interface PluginRowProps {
    // The item's own name, which chooses its picture.
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly kind: string;
    readonly off?: boolean;
    // Scrolls a row that has just appeared onto the screen.
    readonly reveal?: boolean;
    readonly onOpen: () => void;
    // What sits after the name: sign in, menu or install.
    readonly children?: ReactNode;
}

export function PluginRow({ id, name, description, kind, off = false, reveal = false, onOpen, children }: PluginRowProps) {
    const row = useRef<HTMLDivElement>(null);
    // A removed row takes the focus with it, so it is handed to the Add button.
    useLayoutEffect(() => {
        const element = row.current;
        return () => {
            if (element?.contains(document.activeElement)) document.querySelector<HTMLElement>("[data-plugins-add]")?.focus();
        };
    }, []);
    useEffect(() => {
        if (reveal) row.current?.scrollIntoView?.({ block: "nearest" });
    }, [reveal]);
    return (
        <div ref={row} className="plugin-row" data-name={id} data-kind={kind} data-off={off}>
            <button type="button" className="plugin-row-main" onClick={onOpen}>
                <ItemIcon name={id} dimmed={off} />
                <span className="plugin-row-text">
                    <span className="plugin-row-name">{name}</span>
                    <span className="plugin-row-desc">{description}</span>
                </span>
            </button>
            {children}
        </div>
    );
}
