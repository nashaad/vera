import { useRef } from "react";

import { useMenuDismiss } from "../composer/useMenuDismiss.ts";
import { LibraryShapeIcon, MoreIcon, StarIcon } from "../components/Icons.tsx";
import { editedLabel, libraryItemKey } from "../pagepane/library-cards.ts";
import type { LibraryItem } from "../protocol/bridge.ts";
import { DrawingSheet } from "./LibraryPreview.tsx";

export interface LibraryCardProps {
    readonly item: LibraryItem;
    // Undefined when the item's page is no longer served.
    readonly slot: number | undefined;
    readonly canStar: boolean;
    readonly canDelete: boolean;
    readonly now: number;
    readonly menuOpen: boolean;
    readonly error: string | undefined;
    readonly onOpen: () => void;
    readonly onStar: () => void;
    readonly onToggleMenu: () => void;
    readonly onCloseMenu: () => void;
    readonly onDelete: () => void;
}

// One item: its preview, title, age, the star and menu actions, and any failure note.
export function LibraryCard(props: LibraryCardProps) {
    const { item } = props;
    const key = libraryItemKey(item);
    const actions = useRef<HTMLDivElement>(null);
    useMenuDismiss(props.menuOpen, actions, props.onCloseMenu);
    return (
        <div className="library-card-wrap" data-library-item={key} data-starred={item.starred === true || undefined}>
            <button type="button" className="library-card" onClick={props.onOpen}>
                <span className="library-frame" data-slot={props.slot}>
                    <CardSheet item={item} slot={props.slot ?? 0} />
                </span>
                <span className="library-card-title">{item.title}</span>
                <span className="library-card-meta">{editedLabel(item.updatedAt, props.now)}</span>
            </button>
            {props.canStar || props.canDelete ? (
                <div className="library-actions" ref={actions}>
                    {props.canStar ? (
                        <button type="button" className="library-action" data-library-star aria-pressed={item.starred === true} aria-label={item.starred === true ? `Unstar ${item.title}` : `Star ${item.title}`} onClick={props.onStar}>
                            <StarIcon className="library-action-icon" />
                        </button>
                    ) : null}
                    {props.canDelete ? (
                        <button type="button" className="library-action" data-library-more aria-label={`More actions for ${item.title}`} aria-expanded={props.menuOpen} onClick={props.onToggleMenu}>
                            <MoreIcon className="library-action-icon" />
                        </button>
                    ) : null}
                    {props.menuOpen ? (
                        <div className="library-menu" role="menu">
                            <button type="button" role="menuitem" data-library-delete onClick={props.onDelete}>Delete</button>
                        </div>
                    ) : null}
                </div>
            ) : null}
            {props.error === undefined ? null : <p className="library-card-error" data-library-error>{props.error}</p>}
        </div>
    );
}

// The preview is chosen in one step: a drawing, else an excerpt, else the page's blank shape.
function CardSheet({ item, slot }: { readonly item: LibraryItem; readonly slot: number }) {
    if (item.previewPath !== undefined) return <DrawingSheet previewPath={item.previewPath} />;
    if (item.excerpt !== undefined) return <TextSheet title={item.title} excerpt={item.excerpt} />;
    return <BlankSheet slot={slot} />;
}

function TextSheet({ title, excerpt }: { readonly title: string; readonly excerpt: string }) {
    return (
        <span className="library-sheet library-sheet-text" data-library-preview="excerpt">
            <span className="library-sheet-title">{title}</span>
            <span className="library-sheet-body">{excerpt}</span>
        </span>
    );
}

function BlankSheet({ slot }: { readonly slot: number }) {
    return (
        <span className="library-sheet library-sheet-blank" data-slot={slot}>
            <LibraryShapeIcon className="library-icon" slot={slot} />
        </span>
    );
}
