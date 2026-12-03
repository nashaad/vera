// Records whether the host has closed the current watch attempt. A close seen by an earlier attempt does not count.
export interface WatchEnd {
    readonly begin: () => void;
    readonly close: () => void;
    readonly ended: () => boolean;
}

export function createWatchEnd(): WatchEnd {
    let ended = false;
    return {
        begin: () => {
            ended = false;
        },
        close: () => {
            ended = true;
        },
        ended: () => ended,
    };
}
