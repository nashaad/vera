import type { SectionLayout } from "./use-section-layout.ts";

export function SectionOrderFooter({ layout }: { readonly layout: SectionLayout }) {
    return <>
        {layout.orderChanged ? <button type="button" className="arc-home-link arc-home-reset" onClick={layout.resetOrder}>Reset order</button> : null}
        <p className="arc-visually-hidden" role="status" aria-live="polite">{layout.announcement}</p>
    </>;
}
