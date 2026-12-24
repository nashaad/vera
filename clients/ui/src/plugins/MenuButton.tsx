import { useCallback, useState, type ButtonHTMLAttributes, type MouseEvent } from "react";

import type { MenuEntry } from "../commands/menus.ts";
import { ContextMenu } from "../workbench/ContextMenu.tsx";

const BELOW = 6;
const MENU_WIDTH = 220;

interface MenuButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    readonly entries: readonly MenuEntry[];
    readonly onRun: (command: string) => void;
}

interface Point {
    readonly x: number;
    readonly y: number;
    readonly anchorTop: number;
    readonly align: "start" | "end";
}

// Below the button and level with its left edge, unless that would leave the page's column.
function menuPoint(button: HTMLElement): Point {
    const box = button.getBoundingClientRect();
    const column = button.closest(".plugins-page")?.getBoundingClientRect();
    const end = column !== undefined && box.left + MENU_WIDTH > column.right;
    return { x: end ? box.right : box.left, y: box.bottom + BELOW, anchorTop: box.top, align: end ? "end" : "start" };
}

export function MenuButton({ entries, onRun, children, ...button }: MenuButtonProps) {
    const [point, setPoint] = useState<Point | undefined>(undefined);
    const close = useCallback(() => setPoint(undefined), []);
    const open = (event: MouseEvent<HTMLButtonElement>): void => {
        event.currentTarget.focus();
        setPoint(menuPoint(event.currentTarget));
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
