import { useCallback, useRef, useState, type ReactNode } from "react";

import type { MenuEntry } from "../../commands/menus.ts";
import { ContextMenu } from "../../workbench/ContextMenu.tsx";

interface ArcCommandMenuProps {
    readonly label: string;
    readonly className: string;
    readonly children: ReactNode;
    readonly entries: readonly MenuEntry[];
    readonly onRun: (command: string) => void;
}

export function ArcCommandMenu({ label, className, children, entries, onRun }: ArcCommandMenuProps) {
    const [position, setPosition] = useState<{ x: number; y: number }>();
    const pressedWhileOpen = useRef(false);
    const close = useCallback(() => setPosition(undefined), []);

    return <>
        <button
            type="button"
            className={className}
            aria-label={label}
            aria-haspopup="menu"
            aria-expanded={position !== undefined}
            onPointerDownCapture={() => { pressedWhileOpen.current = position !== undefined; }}
            onClick={(event) => {
                if (event.detail !== 0 && pressedWhileOpen.current) {
                    pressedWhileOpen.current = false;
                    return;
                }
                pressedWhileOpen.current = false;
                if (position !== undefined) {
                    close();
                    return;
                }
                event.currentTarget.focus();
                const box = event.currentTarget.getBoundingClientRect();
                setPosition({ x: box.left, y: box.bottom + 4 });
            }}
        >{children}</button>
        {position === undefined ? null : <ContextMenu entries={entries} x={position.x} y={position.y} onRun={onRun} onClose={close} />}
    </>;
}
