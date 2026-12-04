import { useRouter } from "../pages/router.tsx";
import { usePageLinks } from "../pagepane/PageLinks.tsx";
import { showToast } from "./toasts.ts";
import { requestPageShow } from "../views/page-show.ts";
import type { SearchTarget } from "./search-items.ts";

export const NOTES_PAGE = "/x/vera.notes/notes";
export const ARTIFACTS_PAGE = "/x/vera.artifacts/artifacts";

export interface PageListing {
    readonly notes: boolean;
    readonly artifacts: boolean;
}

export function usePageListing(): PageListing {
    const pages = usePageLinks().annex?.pages ?? [];
    return {
        notes: pages.some((page) => page.path === NOTES_PAGE),
        artifacts: pages.some((page) => page.path === ARTIFACTS_PAGE),
    };
}

// Opens what a row names. A note opens the Notes page, then asks it to show the note once it listens.
export function useSearchOpen(): (target: SearchTarget, label: string) => void {
    const { navigate } = useRouter();
    const { annex, open } = usePageLinks();
    return (target, label) => {
        const pageAt = (path: string) => annex?.pages.find((page) => page.path === path);
        switch (target.kind) {
            case "task":
                navigate({ kind: "arcTask", taskId: target.id });
                return;
            case "project":
                navigate({ kind: "arcTasks", scope: { project: target.key, projectName: label } });
                return;
            case "schedule":
                navigate({ kind: "session", agentId: target.address, title: label });
                return;
            case "artifact": {
                const page = pageAt(ARTIFACTS_PAGE);
                if (page === undefined) return;
                const query = new URLSearchParams({ session: target.sessionId, artifact: target.name });
                open({ page, path: `${ARTIFACTS_PAGE}?${query.toString()}` });
                return;
            }
            case "note": {
                const page = pageAt(NOTES_PAGE);
                if (page === undefined) return;
                open({ page, path: NOTES_PAGE });
                void requestPageShow(NOTES_PAGE, { note: target.id }).then((shown) => {
                    if (!shown) showToast("Notes did not open that note.", "danger");
                });
                return;
            }
        }
    };
}
