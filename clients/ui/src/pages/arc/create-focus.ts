import { createContext } from "react";

export const ArcCreatedTaskContext = createContext<((id: string, focus: boolean) => void) | null>(null);
