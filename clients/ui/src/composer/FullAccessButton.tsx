import { WarningIcon } from "../components/Icons.tsx";
import type { PermissionControl } from "./permissionControl.ts";

// Shown only while the mode gives full access, so it is never hidden inside the menu.
export function FullAccessButton({ permission, onOpen }: { readonly permission: PermissionControl; readonly onOpen: () => void }) {
    if (!permission.fullAccess) return null;
    return (
        <button type="button" className="pill-button full-access-button" title={permission.title} disabled={permission.disabled} onClick={onOpen}>
            <WarningIcon className="pill-icon" />
            <span className="pill-label">Full access</span>
        </button>
    );
}
