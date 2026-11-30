interface HostArcReady {
    readonly state: "ready";
    readonly account: string;
    readonly place: string;
}

interface HostArcUnavailable {
    readonly state: "unavailable";
    readonly reason: string;
}

type HostArcStatus = HostArcReady | HostArcUnavailable;

export interface HostArcStore {
    readonly account: string;
    readonly place: string;
    readonly recreatedAt?: string | null;
    readonly recreatedThisRun?: boolean;
    readonly recordError?: string;
    close(): void | Promise<void>;
}

export type HostArcOpener<Store extends HostArcStore = HostArcStore> = (path: string) => Store | Promise<Store>;

export class ArcStoreUnavailableError extends Error {}

export function createHostArcOwner<Store extends HostArcStore>(
    path: string,
    started: Promise<boolean>,
    open: HostArcOpener<Store>,
    onCloseError: (error: unknown) => void = () => {},
    onRecordError: (message: string) => void = () => {},
) {
    let store: Store | undefined;
    let pending: PromiseWithResolvers<HostArcStatus> | undefined;
    let closed = false;
    let recreatedAt: string | null = null;
    let recreatedThisRun = false;
    const unavailable = (reason: string): HostArcStatus => ({ state: "unavailable", reason });
    const reportCloseError = (error: unknown): void => {
        try { onCloseError(error); } catch {}
    };
    const closeStore = (value: HostArcStore): void => {
        try {
            const result = value.close();
            if (result !== undefined) void result.catch(reportCloseError);
        } catch (error) {
            reportCloseError(error);
        }
    };
    const finish = (attempt: PromiseWithResolvers<HostArcStatus>, result: HostArcStatus): void => {
        if (pending === attempt) {
            pending = undefined;
        }
        attempt.resolve(result);
    };
    const startOpen = async (attempt: PromiseWithResolvers<HostArcStatus>): Promise<void> => {
        let opened: Store | undefined;
        try {
            if (!await started || closed) {
                finish(attempt, unavailable("The host did not finish starting."));
                return;
            }
            opened = await open(path);
            if (closed) {
                closeStore(opened);
                finish(attempt, unavailable("The host is shutting down."));
                return;
            }
            if (opened.recordError !== undefined) {
                try { onRecordError(opened.recordError); } catch {}
            }
            if (opened.recreatedAt != null) recreatedAt = opened.recreatedAt;
            if (opened.recreatedThisRun === true) recreatedThisRun = true;
            const result: HostArcStatus = { state: "ready", account: opened.account, place: opened.place };
            store = opened;
            finish(attempt, result);
        } catch (error) {
            if (opened !== undefined && store !== opened) closeStore(opened);
            const reason = error instanceof Error ? error.message.trim().slice(0, 1_024) : "";
            finish(attempt, unavailable(reason || "Arc could not be opened."));
        }
    };
    function openStatus(): Promise<HostArcStatus> {
        if (closed) return Promise.resolve(unavailable("The host is shutting down."));
        if (store !== undefined) return Promise.resolve({ state: "ready", account: store.account, place: store.place });
        if (pending === undefined) {
            const attempt = Promise.withResolvers<HostArcStatus>();
            pending = attempt;
            void startOpen(attempt);
        }
        return pending.promise;
    }
    function status(): Promise<HostArcStatus> {
        return openStatus();
    }
    async function getWith(): Promise<Store> {
        const result = await openStatus();
        if (result.state === "unavailable") throw new ArcStoreUnavailableError(result.reason);
        if (closed || store === undefined) throw new ArcStoreUnavailableError("Arc store is shutting down.");
        return store;
    }

    return {
        status,
        recreation: () => ({ recreatedAt, recreatedThisRun }),
        get: () => getWith(),
        close(): void {
            if (closed) return;
            closed = true;
            pending?.resolve(unavailable("The host is shutting down."));
            pending = undefined;
            if (store !== undefined) {
                const opened = store;
                store = undefined;
                closeStore(opened);
            }
        },
    };
}
