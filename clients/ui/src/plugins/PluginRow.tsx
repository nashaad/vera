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

// The row that last took the focus away with it, kept in case a reconnect brings it back.
let lostFocus: { readonly id: string; readonly part: string } | undefined;

function addButton(): HTMLElement | null {
    return document.querySelector<HTMLElement>("[data-plugins-add]");
}

export function PluginRow({ id, name, description, kind, off = false, reveal = false, onOpen, children }: PluginRowProps) {
    const row = useRef<HTMLDivElement>(null);
    // A row that goes away takes the focus with it, so it is handed to the Add button.
    useLayoutEffect(() => {
        const element = row.current;
        if (lostFocus?.id === id) {
            if (document.activeElement === addButton()) element?.querySelector<HTMLElement>(lostFocus.part)?.focus();
            lostFocus = undefined;
        }
        return () => {
            const focused = document.activeElement;
            if (!element?.contains(focused)) return;
            lostFocus = { id, part: `.${focused?.classList[0]}` };
            addButton()?.focus();
        };
    }, [id]);
    useEffect(() => {
        if (reveal) row.current?.scrollIntoView?.({ block: "nearest" });
    }, [reveal]);
    return (
        <div ref={row} className="plugin-row" data-name={id} data-kind={kind} data-off={off}>
            <button type="button" className="plugin-row-main" onClick={onOpen}>
                <ItemIcon name={id} dimmed={off} />
                <span className="plugin-row-text">
                    <span className="plugin-row-name" title={name}>{name}</span>
                    <span className="plugin-row-desc">{description}</span>
                </span>
            </button>
            {children}
        </div>
    );
}
