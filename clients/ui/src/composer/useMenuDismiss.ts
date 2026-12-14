import { useEffect, type RefObject } from "react";

// Closes on an outside press or Escape. A press inside a frame only shows as a window blur.
export function useMenuDismiss(open: boolean, root: RefObject<HTMLElement | null>, close: () => void): void {
    useEffect(() => {
        if (!open) return undefined;
        const onPointer = (event: MouseEvent): void => {
            if (root.current !== null && event.target instanceof Node && !root.current.contains(event.target)) close();
        };
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === "Escape") close();
        };
        document.addEventListener("mousedown", onPointer);
        window.addEventListener("blur", close);
        document.addEventListener("keydown", onKey);
        return () => {
            document.removeEventListener("mousedown", onPointer);
            window.removeEventListener("blur", close);
            document.removeEventListener("keydown", onKey);
        };
    }, [open, root, close]);
}
