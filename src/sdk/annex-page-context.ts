export interface VeraAnnexContextItem {
    readonly label: string;
    readonly text: string;
}

export type VeraAnnexContextProvider = () => VeraAnnexContextItem | undefined | Promise<VeraAnnexContextItem | undefined>;

export interface VeraAnnexDesktopContext {
    setContextProvider(provider: VeraAnnexContextProvider | undefined): void;
    offerDraft(text: string): void;
}
