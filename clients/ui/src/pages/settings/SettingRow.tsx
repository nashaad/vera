import type { ReactNode } from "react";

import { useSettingRow } from "./RowHighlight.tsx";

export interface SettingRowProps {
    // Matches a row in SETTINGS_ROWS, so the search can find this row on screen.
    readonly id?: string;
    readonly name: string;
    readonly description?: string;
    // Shown inline after the description, such as a small help button.
    readonly descriptionExtra?: ReactNode;
    // The control on the right, when the row has one.
    readonly children?: ReactNode;
}

export function SettingRow({ id, name, description, descriptionExtra, children }: SettingRowProps) {
    const rowAttributes = useSettingRow(id);
    return (
        <div className="setting" {...rowAttributes}>
            <div className="setting-body">
                <div className="setting-name">{name}</div>
                {description === undefined || description === "" ? null : (
                    <div className="setting-desc">
                        {description}
                        {descriptionExtra}
                    </div>
                )}
            </div>
            {children}
        </div>
    );
}
