import { WarningIcon } from "../components/Icons.tsx";
import { OverlaySheet } from "../overlays/OverlaySheet.tsx";

export function quitBackgroundCommandWarningText(count: number): string {
    const command = count === 1 ? "command is" : "commands are";
    return `${count} background ${command} running.`;
}

// Keep at module level: a ref made on each render would move focus again.
function focusWhileShown(button: HTMLButtonElement | null) {
    if (button === null) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    button.focus();
    return () => previous?.focus();
}

export function QuitBackgroundCommandsSheet({
    count,
    onCancel,
    onKeepRunning,
    onStop,
}: {
    readonly count: number;
    readonly onCancel: () => void;
    readonly onKeepRunning: () => void;
    readonly onStop: () => void;
}) {
    return (
        <OverlaySheet
            title="Quit Vera?"
            Icon={WarningIcon}
            onClose={onCancel}
            name="quit-background-commands"
            prompt
            foot={(
                <>
                    <div className="session-sheet-foot-row">
                        <button type="button" className="session-button" ref={focusWhileShown} onClick={onCancel}>Cancel</button>
                        <button type="button" className="session-button" onClick={onKeepRunning}>Keep running</button>
                        <button type="button" className="session-button session-button-primary" onClick={onStop}>Stop and quit</button>
                    </div>
                    <p className="session-sheet-text">Keep running: stops after ten idle minutes.</p>
                </>
            )}
        >
            <p>{quitBackgroundCommandWarningText(count)}</p>
        </OverlaySheet>
    );
}
