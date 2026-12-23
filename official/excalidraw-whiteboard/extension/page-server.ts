import { boardRoutes } from "../routes";
import { openBoards, PAGE_AUTHOR } from "./board-store";

type RouteHandler = (request: Request, url: URL) => Response | Promise<Response>;

interface PageServerApi {
    readonly storage: { readonly profile: string };
    route(path: string, handler: RouteHandler): void;
}

export function activatePage(page: PageServerApi): () => void {
    const { store, service } = openBoards(page.storage.profile);
    const routes = boardRoutes(service, { authorFor: () => PAGE_AUTHOR });
    for (const [name, handler] of Object.entries(routes)) {
        page.route(name, handler);
    }
    return () => {
        service.close();
        store.close();
    };
}
