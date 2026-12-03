import { currentRoute, sameRoute, type RouterState } from "../routes.ts";
import { arcDraftIsDirty } from "./draft-guard.ts";

export function arcNavigationNeedsWarning(current: RouterState, proposed: RouterState): boolean {
    return arcDraftIsDirty() && !sameRoute(currentRoute(current), currentRoute(proposed));
}
