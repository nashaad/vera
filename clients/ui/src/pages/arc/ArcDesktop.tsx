import { createContext, useContext, type ReactNode } from "react";

const ArcDesktopContext = createContext(false);

export function ArcDesktopProvider({ children }: { readonly children: ReactNode }) {
    return <ArcDesktopContext.Provider value>{children}</ArcDesktopContext.Provider>;
}

export function useArcDesktop(): boolean {
    return useContext(ArcDesktopContext);
}
