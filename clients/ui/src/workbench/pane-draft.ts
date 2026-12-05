import type { ContentAreaId } from "../layout/model.ts";
import type { Route } from "../pages/routes.ts";

export function paneDraftAvailable(
    area: ContentAreaId,
    route: Route["kind"],
    rightVisible: boolean,
    rightChat: boolean,
): boolean {
    if (area === "center") return rightVisible && rightChat;
    return route === "session" || route === "home";
}
