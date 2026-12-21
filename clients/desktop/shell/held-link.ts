// Holds the newest link macOS sent before the desktop package took over, and passes links on after that.
export interface LinkHold {
    receive(link: string): void;
    takeOver(onLink: (link: string) => void): void;
}

export function createLinkHold(): LinkHold {
    let held: string | undefined;
    let deliver: ((link: string) => void) | undefined;
    return {
        receive(link) {
            if (deliver === undefined) {
                held = link;
                return;
            }
            deliver(link);
        },
        takeOver(onLink) {
            deliver = onLink;
            if (held === undefined) return;
            const link = held;
            held = undefined;
            onLink(link);
        },
    };
}
