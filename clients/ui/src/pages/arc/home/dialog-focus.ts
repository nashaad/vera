import { useEffect, useState } from "react";

// Reads the element that had focus before the dialog rendered, since its own autofocus moves focus at once.
// On close, focus goes back to it when it is still on the page.
export function useReturnFocus(): void {
    const [opener] = useState(() => document.activeElement);
    useEffect(() => () => {
        if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    }, [opener]);
}
