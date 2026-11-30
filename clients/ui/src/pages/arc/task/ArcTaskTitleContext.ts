import { createContext } from "react";

export const ArcTaskTitleContext = createContext<((taskId: string, title: string) => void) | null>(null);

export function arcTaskTitleFallback(taskId: string): string {
    return taskId.replace(/^[^/]+\/([^/]+)\/(\d+)$/, "$1-$2");
}
