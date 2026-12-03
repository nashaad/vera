// Desktop UI rates and Arc page limits.

// Streamed text is applied to the transcript at most this often.
export const STREAM_FLUSH_MS = 250;
// The same, while the window is hidden or not focused.
export const STREAM_BACKGROUND_FLUSH_MS = 1_000;
// Session list refresh while attached to the host.
export const HOST_POLL_MS = 3_000;
export const ARC_PAGE_POLL_MS = 3_000;
export const ARC_PAGE_REQUEST_TIMEOUT_MS = 10_000;
export const ARC_PAGE_BACK_LIMIT = 20;
export const ARC_PAGE_MAX_OUTSTANDING = 8;
export const ARC_PAGE_MAX_WAITING = 8;
export const ARC_BOARD_MAX_GROUPS = 200;
export const ARC_STALE_AFTER_MS = 600_000;
export const ARC_TASK_LIST_PAGE_SIZE = 50;
export const ARC_TASK_LIST_MAX_ITEMS = 200;
// Relative times on the work page ("5m ago").
export const NOW_TICK_MS = 60_000;
