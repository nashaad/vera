import { createContext, useContext, type ReactNode, type Ref } from "react";
import { createPortal } from "react-dom";

import { PlusIcon } from "../../components/Icons.tsx";

// undefined: not inside the Arc frame. null: inside the frame, but this screen is not the one shown.
export const ArcHeaderSlot = createContext<HTMLElement | null | undefined>(undefined);

interface ScreenHeadingProps {
    readonly title: string;
    // Focus target for the title when it is not drawn.
    readonly titleRef?: Ref<HTMLHeadingElement>;
    readonly crumb?: ReactNode;
    // Controls other than the main button.
    readonly controls?: ReactNode;
    // The screen's main button. The frame draws it at the right end of its tab row.
    readonly action?: ReactNode;
}

// Outside the frame a screen draws its own heading. Inside it the frame's tab row is the title.
export function ScreenHeading({ title, titleRef, crumb, controls, action }: ScreenHeadingProps) {
    const slot = useContext(ArcHeaderSlot);
    if (slot === undefined) {
        return <header className="arc-heading">
            <div>{crumb}<h1 ref={titleRef} tabIndex={titleRef ? -1 : undefined}>{title}</h1></div>
            <div className="actions">{controls}{action}</div>
        </header>;
    }
    const hasBar = crumb !== undefined || controls !== undefined;
    return <>
        {titleRef ? <h2 className="arc-visually-hidden" ref={titleRef} tabIndex={-1}>{title}</h2> : null}
        {hasBar ? <div className="arc-screen-bar">{crumb}<div className="actions">{controls}</div></div> : null}
        {slot !== null && action !== undefined ? createPortal(action, slot) : null}
    </>;
}

interface ArcNewButtonProps {
    readonly label: string;
    readonly onClick: () => void;
    readonly disabled?: boolean;
    readonly title?: string;
    readonly ref?: Ref<HTMLButtonElement>;
    // Shown before the label outside the frame. Inside the frame the icon is always shown.
    readonly icon?: boolean;
}

// The frame shows only the plus when the row is narrow; the label stays as the accessible name.
export function ArcNewButton({ label, onClick, disabled, title, ref, icon = false }: ArcNewButtonProps) {
    const inFrame = useContext(ArcHeaderSlot) !== undefined;
    if (!inFrame) {
        return <button ref={ref} className="solid-btn" type="button" disabled={disabled} title={title} onClick={onClick}>
            {icon ? <PlusIcon /> : null}{label}
        </button>;
    }
    return <button ref={ref} className="solid-btn arc-frame-new" type="button" disabled={disabled} title={title ?? label} onClick={onClick}>
        <PlusIcon /><span>{label}</span>
    </button>;
}
