import type { VeraAnnexPageTarget } from "./annex-page-open.ts";

export interface VeraAnnexContextItem {
    readonly label: string;
    readonly text: string;
}

export type VeraAnnexContextProvider = () => VeraAnnexContextItem | undefined | Promise<VeraAnnexContextItem | undefined>;

export interface VeraAnnexDesktopContext {
    setContextProvider(provider: VeraAnnexContextProvider | undefined): void;
    subscribeDraftAvailability(listener: (available: boolean) => void): () => void;
    offerDraft(text: string): void;
    saveFile(suggestedName: string, prepare: () => Promise<string>): Promise<"saved" | "cancelled">;
    openPage(target: VeraAnnexPageTarget): Promise<boolean>;
}
