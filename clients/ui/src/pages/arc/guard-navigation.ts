import { currentRoute, reduceRouter, sameRoute, type RouterAction, type RouterState } from "../routes.ts";
import { arcDraftIsDirty } from "./draft-guard.ts";

export function arcNavigationNeedsWarning(state: RouterState, action: RouterAction): boolean {
    if (!arcDraftIsDirty()) return false;
    return !sameRoute(currentRoute(state), currentRoute(reduceRouter(state, action)));
}
