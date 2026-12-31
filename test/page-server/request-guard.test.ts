import { expect, test } from "bun:test";

import { refuseForeignRequest } from "../../src/page-server/request-guard.ts";

const PORT = 7461;

function refusedStatus(headers: Record<string, string>): number | undefined {
    const request = new Request(`http://127.0.0.1:${PORT}/usage`, {
        headers: { host: `127.0.0.1:${PORT}`, ...headers },
    });
    return refuseForeignRequest(request, PORT)?.status;
}

test("@core another site cannot show a page in a frame", () => {
    for (const site of ["cross-site", "same-site"]) {
        expect(refusedStatus({ "sec-fetch-dest": "iframe", "sec-fetch-site": site })).toBe(403);
        expect(refusedStatus({ "sec-fetch-dest": "object", "sec-fetch-site": site })).toBe(403);
    }
});

test("@core a page opened from a link, its own frames and the desktop's frames are served", () => {
    expect(refusedStatus({})).toBeUndefined();
    expect(refusedStatus({ "sec-fetch-dest": "document", "sec-fetch-site": "cross-site" })).toBeUndefined();
    expect(refusedStatus({ "sec-fetch-dest": "iframe", "sec-fetch-site": "same-origin" })).toBeUndefined();
    expect(refusedStatus({
        "sec-fetch-dest": "iframe",
        "sec-fetch-site": "cross-site",
        "user-agent": "Mozilla/5.0 Chrome/140.0 Electron/38.0 Safari/537.36",
    })).toBeUndefined();
});
