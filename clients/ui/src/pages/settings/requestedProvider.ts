// A provider the Connect wizard should open, asked for before Settings > Providers is on screen.
const FRESH_MS = 5000;

let requested: { readonly id: string; readonly at: number } | undefined;

export function requestProviderWizard(id: string, now: number = Date.now()): void {
    requested = { id, at: now };
}

export function takeRequestedProviderWizard(now: number = Date.now()): string | undefined {
    const current = requested;
    requested = undefined;
    return current !== undefined && now - current.at <= FRESH_MS ? current.id : undefined;
}
