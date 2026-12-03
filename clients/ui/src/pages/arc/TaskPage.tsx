import type { TaskBodyEditorProps } from "./TaskBodyEditor.tsx";
import { LegacyTaskPage } from "./task/LegacyTaskPage.tsx";
import { LiveTaskPage } from "./task/LiveTaskPage.tsx";
import type { ArcTaskPageData, ArcTaskPageSource } from "./types.ts";

export interface ArcTaskPageProps {
    readonly data?: ArcTaskPageData;
    readonly taskRef?: string;
    readonly source?: ArcTaskPageSource;
    readonly onSaveBody?: TaskBodyEditorProps["onSave"];
    readonly onDirtyChange?: (dirty: boolean) => void;
    readonly onOpenTask?: (id: string) => void;
    readonly onOpenSession?: (id: string) => void;
}

export function ArcTaskPage({ source, data, taskRef, ...props }: ArcTaskPageProps) {
    if (!source) return data ? <LegacyTaskPage {...props} data={data} /> : null;
    const taskId = data?.task.id ?? taskRef;
    if (!taskId) return null;
    return <LiveTaskPage {...props} taskId={taskId} shortId={data?.task.shortId ?? taskId} source={source} />;
}
