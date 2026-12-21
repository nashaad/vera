import { createContext } from "react";

export const ArcTaskTitleContext = createContext<((taskId: string, title: string) => void) | null>(null);
