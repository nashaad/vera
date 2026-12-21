import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { CommandRegistry } from "../../clients/ui/src/commands/registry.ts";
import { RouterProvider } from "../../clients/ui/src/pages/router.tsx";
import { PageServerFrame } from "../../clients/ui/src/views/PageServerFrame.tsx";
import { WorkbenchContext, type WorkbenchApi } from "../../clients/ui/src/workbench/context.tsx";
import { initialWorkbenchState } from "../../clients/ui/src/workbench/state.ts";

test("@core page server frame delegates clipboard write only", () => {
    const markup = renderToStaticMarkup(
        <WorkbenchContext.Provider value={{} as WorkbenchApi}>
            <RouterProvider
                commands={new CommandRegistry()}
                loaded
                workbench={initialWorkbenchState()}
                restoredSessionId={undefined}
                dispatchWorkbench={() => {}}
                getWorkbench={() => initialWorkbenchState()}
                proposeWorkbench={() => initialWorkbenchState()}
            >
                <PageServerFrame
                    pageServer={{ ok: true, url: "http://127.0.0.1:8090/", pages: [] }}
                    entry="/x/vera.notes/editor"
                    title="Notes"
                    round={0}
                    path="/x/vera.notes/editor"
                    visible
                    eligible
                />
            </RouterProvider>
        </WorkbenchContext.Provider>,
    );
    expect(markup.match(/\sallow="[^"]*"/g)).toEqual([' allow="clipboard-write"']);
    expect(markup).toContain('sandbox="allow-scripts allow-same-origin allow-forms"');
});
