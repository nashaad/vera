import type { VeraPageApi } from "../../../../src/sdk/pages.ts";
import type { JsonValue } from "../../../../src/sdk/hooks.ts";

export function activatePage(page: VeraPageApi): void {
    page.route("read", async (request) => Response.json(await page.host.call("vera.notes", "read", await request.json() as JsonValue)));
    page.route("save", async (request) => Response.json(await page.host.call("vera.notes", "save", await request.json() as JsonValue)));
}
