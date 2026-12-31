import { useCallback, useState, type ButtonHTMLAttributes, type MouseEvent } from "react";

import type { MenuEntry } from "../commands/menus.ts";
import { ContextMenu } from "../workbench/ContextMenu.tsx";

const BELOW = 6;
const MENU_WIDTH = 220;

interface MenuButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    readonly entries: readonly MenuEntry[];
    readonly onRun: (command: string) => void;
    // "end" always lines the menu up with the button's right edge.
    readonly align?: "end";
}

interface Point {
    readonly x: number;
    readonly y: number;
    readonly anchorTop: number;
    readonly align: "start" | "end";
}

// Below the button and level with its left edge, unless `align` is "end" or that would leave the page's column.
function menuPoint(button: HTMLElement, align: "end" | undefined): Point {
    const box = button.getBoundingClientRect();
    const column = button.closest(".plugins-page")?.getBoundingClientRect();
    const end = align === "end" || (column !== undefined && box.left + MENU_WIDTH > column.right);
    return { x: end ? box.right : box.left, y: box.bottom + BELOW, anchorTop: box.top, align: end ? "end" : "start" };
}

export function MenuButton({ entries, onRun, align, children, ...button }: MenuButtonProps) {
    const [point, setPoint] = useState<Point | undefined>(undefined);
    const close = useCallback(() => setPoint(undefined), []);
    const open = (event: MouseEvent<HTMLButtonElement>): void => {
        event.currentTarget.focus();
        setPoint(menuPoint(event.currentTarget, align));
    };
    return (
        <>
            <button type="button" aria-haspopup="menu" aria-expanded={point !== undefined} {...button} onClick={open}>
                {children}
            </button>
            {point === undefined ? null : <ContextMenu {...point} modal className="plugins-menu" entries={entries} onRun={onRun} onClose={close} />}
        </>
    );
}
