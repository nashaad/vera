import type { ReactNode } from "react";

// Work, Library, Plugins and Arc are reached from the sidebar. Their headings share one size and place.

export function PageTitleRow({ title, className, children }: {
    readonly title: string;
    readonly className?: string;
    // The page's controls, at the end of the heading's row.
    readonly children?: ReactNode;
}) {
    return (
        <header className={className === undefined ? "page-title-row" : `page-title-row ${className}`}>
            <h1 className="page-title">{title}</h1>
            {children}
        </header>
    );
}

export function TitledPage({ frameClassName, className, children }: {
    readonly frameClassName?: string;
    readonly className?: string;
    readonly children: ReactNode;
}) {
    return (
        <div className="page-scroll">
            <div className={frameClassName === undefined ? "page page-titled" : `page page-titled ${frameClassName}`}>
                <div className={className === undefined ? "page-inner" : `page-inner ${className}`}>{children}</div>
            </div>
        </div>
    );
}
