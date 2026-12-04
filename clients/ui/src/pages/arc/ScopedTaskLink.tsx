import { createContext, useContext, type ReactNode } from "react";
import type { TaskScope } from "../routes.ts";

export const TaskScopeContext = createContext<((scope: TaskScope) => void) | undefined>(undefined);

export function ScopedTaskLink({ scope, children }: { scope: TaskScope; children: ReactNode }) {
    const open = useContext(TaskScopeContext);
    return open ? <button type="button" className="arc-scope-link" onClick={() => open(scope)}>{children}</button> : <>{children}</>;
}
