import { expect, test } from "bun:test";

import { backgroundTaskKind, type BackgroundTaskKind } from "../../clients/ui/src/session/backgroundTaskKind.ts";

test("background task kinds come from the command text", () => {
    const expected: ReadonlyArray<readonly [string, BackgroundTaskKind]> = [
        ["bun run dev", "Server"],
        ["bun test --watch test/crow.test.ts", "Test"],
        ["bunx tsc --noEmit", "Build"],
        ["bun run build && bun run smoke:nest", "Build"],
        ["rg --files-with-matches 'crow' src clients", "Shell"],
        ["bun install", "Shell"],
        ["git log --oneline -20 --stat", "Shell"],
        ["rg 'jest|vitest' src", "Shell"],
        ["cd deck && NEST=1 npm run test:unit", "Test"],
        ["timeout 60 uv run pytest -q", "Test"],
        ["python3 manage.py runserver 8000", "Server"],
        ["docker compose up -d", "Server"],
        ["cargo build --release", "Build"],
        ["", "Shell"],
    ];
    for (const [command, kind] of expected) {
        expect([command, backgroundTaskKind(command)]).toEqual([command, kind]);
    }
});
