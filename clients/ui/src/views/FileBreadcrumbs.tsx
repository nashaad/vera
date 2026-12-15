import { ChevronRightIcon } from "../components/Icons.tsx";
import { pathUnder } from "./files.ts";
import "../styles/file-breadcrumbs.css";

export interface FileBreadcrumbsProps {
    readonly folder: string;
    readonly path: string;
}

// A path outside the folder has no relative form, so it is shown whole.
export function breadcrumbSegments(folder: string, path: string): readonly string[] {
    return pathUnder(folder, path).split(/[\\/]+/).filter((segment) => segment !== "");
}

// The row is clipped from the left, so the file name stays visible in a narrow pane. Segments are not links.
export function FileBreadcrumbs({ folder, path }: FileBreadcrumbsProps) {
    const segments = breadcrumbSegments(folder, path);
    return <nav className="file-breadcrumbs" aria-label="File path" title={segments.join(" / ")}>
        <ol>
            {segments.map((segment, index) => <li key={`${index}:${segment}`}>
                {index === 0 ? null : <span className="file-breadcrumbs-chevron" aria-hidden="true"><ChevronRightIcon /></span>}
                <span>{segment}</span>
            </li>)}
        </ol>
    </nav>;
}
