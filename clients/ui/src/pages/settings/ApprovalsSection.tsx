import { useState } from "react";

import { offerFullAccess, useFullAccessOffered } from "../../session/fullAccess.ts";
import { approvalDefaultLabel } from "../../state/approvalDefault.ts";
import { useViewEnvironment } from "../../views/env.tsx";
import { SettingRow } from "./SettingRow.tsx";

// Turning Full access on asks first; turning it off does not.
function FullAccessRow() {
    const offered = useFullAccessOffered();
    const [confirming, setConfirming] = useState(false);
    const confirm = (on: boolean): void => {
        if (on) offerFullAccess(true);
        setConfirming(false);
    };
    return (
        <>
            <SettingRow
                id="approvals.offer-full-access"
                name="Offer Full access"
                description="Lists Full access in the approval menus and lets /permissions choose it. Kept in this window's storage."
            >
                <button
                    type="button"
                    role="switch"
                    aria-checked={offered}
                    aria-label="Offer Full access"
                    className="appearance-switch"
                    onClick={() => (offered ? offerFullAccess(false) : setConfirming(true))}
                >
                    <span className="appearance-switch-knob" />
                </button>
            </SettingRow>
            {confirming ? (
                <div
                    className="setting-confirm"
                    role="alertdialog"
                    aria-label="Offer Full access"
                    onKeyDown={(event) => {
                        if (event.key === "Escape") confirm(false);
                    }}
                >
                    <p className="setting-confirm-text">
                        A session in Full access runs any command your user account can and changes any file it can reach, without asking you first. Show Full access in the approval menus?
                    </p>
                    <div className="setting-confirm-actions">
                        <button type="button" className="button" autoFocus onClick={() => confirm(false)}>Cancel</button>
                        <button type="button" className="button request-danger" onClick={() => confirm(true)}>Offer Full access</button>
                    </div>
                </div>
            ) : null}
        </>
    );
}

export function ApprovalsSection() {
    const { connection } = useViewEnvironment();
    return (
        <>
            <h1>Approvals</h1>
            <FullAccessRow />
            <SettingRow
                id="approvals.default-mode"
                name="Default approval mode"
                description="The mode new sessions start in. Set it from a session: open the approval pill under the composer and choose Make this the default for new sessions."
            >
                <span>{approvalDefaultLabel(connection)}</span>
            </SettingRow>
            <SettingRow
                id="approvals.standing-permissions"
                name="Standing permissions"
                description="What Always allow has allowed in every session, and what Allow for this chat has allowed in one. Each session's approval pill lists them with a button to remove each."
            />
            <p className="settings-note">Standing permissions are listed in a session's approval menu.</p>
        </>
    );
}
