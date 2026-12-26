import type { ReactNode } from "react";

import { RefreshIcon, SearchIcon } from "../components/Icons.tsx";
import { PageTitleRow } from "../pages/TitledPage.tsx";

export interface PageSearch {
    readonly label: string;
    readonly query: string;
    readonly onQuery: (query: string) => void;
}

interface PageHeaderProps {
    // Left out where there is nothing to search, reload or add.
    readonly search?: PageSearch;
    readonly onReload?: () => void;
    readonly children?: ReactNode;
}

export function PageHeader({ search, onReload, children }: PageHeaderProps) {
    return (
        <PageTitleRow title="Plugins" className="plugins-head">
            {search === undefined ? null : (
                <label className="plugins-search">
                    <SearchIcon />
                    <input
                        type="search"
                        aria-label={search.label}
                        placeholder={search.label}
                        value={search.query}
                        onChange={(event) => search.onQuery(event.target.value)}
                    />
                </label>
            )}
            {onReload === undefined ? null : (
                <button type="button" className="plugins-reload" aria-label="Reload" title="Reload" onClick={onReload}>
                    <RefreshIcon />
                </button>
            )}
            {children}
        </PageTitleRow>
    );
}
