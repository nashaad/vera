import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { FileBreadcrumbs, breadcrumbSegments } from "../../clients/ui/src/views/FileBreadcrumbs.tsx";

test("segments are the path relative to the session folder", () => {
    expect(breadcrumbSegments("/work/session", "/work/session/src/app/main.ts")).toEqual(["src", "app", "main.ts"]);
    expect(breadcrumbSegments("/work/session/", "/work/session/notes.md")).toEqual(["notes.md"]);
});

test("a path outside the folder is shown whole", () => {
    expect(breadcrumbSegments("/work/session", "/elsewhere/readme.md")).toEqual(["elsewhere", "readme.md"]);
});

test("breadcrumbs render chevrons between segments and no links or buttons", () => {
    const markup = renderToStaticMarkup(<FileBreadcrumbs folder="/work/session" path="/work/session/src/app/main.ts" />);
    expect(markup).toContain('aria-label="File path"');
    expect(markup.match(/file-breadcrumbs-chevron/g)).toHaveLength(2);
    expect(markup).not.toContain("<a ");
    expect(markup).not.toContain("<button");
    expect(markup).toContain('title="src / app / main.ts"');
});
