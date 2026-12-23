import type { ArcTaskListOptions } from "../TaskFilters.tsx";
import { useArcPageVisibility } from "../live-controls.tsx";
import type { ArcPageVisibility } from "../page-controller.ts";
import { AssessedHome } from "./AssessedHome.tsx";
import { RecordedHome } from "./RecordedHome.tsx";
import type { HomeSettingsState } from "./use-home-settings.ts";

export interface ArcHomePageProps {
    readonly homeSettings: HomeSettingsState;
    // Shows the saved assessment and its controls. Without it, Home shows only what Arc records.
    readonly assessment?: boolean;
    // Decides whether the task opens in the center pane or the right pane.
    readonly onOpenTask: (id: string) => void;
    readonly onOpenTasks?: (id?: number, criteria?: ArcTaskListOptions) => void;
    // Opens the existing New task form with this title.
    readonly onNewTask?: (title: string) => void;
}

export interface HomeViewProps extends Omit<ArcHomePageProps, "assessment"> {
    readonly visibility: ArcPageVisibility;
}

export function ArcHomePage({ assessment = false, ...props }: ArcHomePageProps) {
    const visibility = useArcPageVisibility();
    if (!visibility) return <div className="arc-empty" role="status">Home not loaded.</div>;
    return assessment ? <AssessedHome {...props} visibility={visibility} /> : <RecordedHome {...props} visibility={visibility} />;
}
