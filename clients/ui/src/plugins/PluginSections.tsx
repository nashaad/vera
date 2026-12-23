import { CheckIcon, ChevronDownIcon, FolderIcon, MoreIcon } from "../components/Icons.tsx";
import type { CustomizeKind } from "../customize/catalog.ts";
import type { PluginListing } from "./catalog.ts";
import { FolderMenu } from "./FolderMenu.tsx";
import {
    pluginName,
    pluginOff,
    pluginRowMeta,
    pluginSectionEmpty,
    seeMoreLabel,
    type PluginItem,
    type PluginScope,
    type PluginSection,
} from "./items.ts";
import { KindIcon } from "./KindIcon.tsx";

const FIRST_ROWS = 6;

function PluginRow({ item, listing, folder, home, onOpen, onMenu }: {
    readonly item: PluginItem;
    // Set for a plugin installed from the catalog.
    readonly listing: PluginListing | undefined;
    readonly folder: string | undefined;
    readonly home: string | undefined;
    readonly onOpen: () => void;
    readonly onMenu: (point: { readonly x: number; readonly y: number }) => void;
}) {
    const meta = pluginRowMeta(item, folder, home);
    const off = pluginOff(item);
    return (
        <li
            className="plugin-row"
            data-kind={item.kind}
            data-name={item.name}
            data-failed={item.failed}
            data-off={off}
            data-scope={item.scope}
            {...(item.extension === undefined ? {} : {
                "data-desktop-extension": item.extension.id,
                "data-enabled": item.extension.enabled,
            })}
        >
            <button type="button" className="plugin-row-main" onClick={onOpen}>
                <span className="plugin-tile" data-kind={item.kind} data-off={off}>
                    <KindIcon kind={item.kind} />
                </span>
                <span className="plugin-row-body">
                    <span className="plugin-row-name">{listing?.name ?? pluginName(item)}</span>
                    {item.kind === "plugins" ? null : (
                        <span className="plugin-row-desc">{item.description.length === 0 ? "No description." : item.description}</span>
                    )}
                    <span className="plugin-row-meta">
                        {listing === undefined ? null : <span>{listing.publisher}</span>}
                        {listing !== undefined && meta.detail !== undefined ? <span className="plugin-dot">·</span> : null}
                        {meta.extension === undefined ? null : <span>{meta.extension}</span>}
                        {meta.extension !== undefined && meta.detail !== undefined ? <span className="plugin-dot">·</span> : null}
                        {meta.detail === undefined ? null : item.kind === "plugins" ? <span>{meta.detail}</span> : <code>{meta.detail}</code>}
                    </span>
                </span>
                <span className="plugin-row-end">
                    {off ? <span className="plugin-off">Off</span> : item.failed ? null : <CheckIcon className="plugin-check" />}
                </span>
            </button>
            <button
                type="button"
                className="plugin-row-more"
                aria-label={`More for ${item.name}`}
                aria-haspopup="menu"
                onClick={(event) => {
                    const box = event.currentTarget.getBoundingClientRect();
                    onMenu({ x: box.right - 8, y: box.bottom + 4 });
                }}
            >
                <MoreIcon />
            </button>
        </li>
    );
}

const SECTION_TITLES: Readonly<Record<PluginScope, string>> = {
    folder: "In this folder",
    home: "Your home",
    builtin: "Built in",
};

function sectionNote(scope: PluginScope, folderLabel: string | undefined): string | undefined {
    if (scope === "folder") return folderLabel === undefined ? undefined : `Loads only in ${folderLabel}`;
    if (scope === "home") return "Loads in every folder";
    return "Ships with Vera";
}

interface PluginSectionBlockProps {
    readonly section: PluginSection;
    readonly kind: CustomizeKind;
    readonly folder: string | undefined;
    readonly folderLabel: string | undefined;
    readonly folders: readonly string[];
    readonly home: string | undefined;
    readonly open: boolean;
    readonly expanded: boolean;
    readonly onToggle: () => void;
    readonly onExpand: () => void;
    readonly onPickFolder: (folder: string) => void;
    readonly listingFor: (item: PluginItem) => PluginListing | undefined;
    readonly onOpen: (item: PluginItem) => void;
    readonly onMenu: (item: PluginItem, point: { readonly x: number; readonly y: number }) => void;
}

export function PluginSectionBlock({
    section,
    kind,
    folder,
    folderLabel,
    folders,
    home,
    open,
    expanded,
    onToggle,
    onExpand,
    onPickFolder,
    listingFor,
    onOpen,
    onMenu,
}: PluginSectionBlockProps) {
    const { scope, items } = section;
    const title = (
        <span className="plugin-section-title">
            <b>{SECTION_TITLES[scope]}</b>
            {items.length > 0 ? <span className="customize-count" data-plugin-section-count={scope}>{items.length}</span> : null}
        </span>
    );
    const note = sectionNote(scope, folderLabel);
    const shown = expanded ? items : items.slice(0, FIRST_ROWS);
    const more = expanded ? undefined : seeMoreLabel(items.slice(FIRST_ROWS).map(pluginName));
    return (
        <section className="plugin-section" data-section={scope}>
            <div className="plugin-section-head">
                {title}
                {note === undefined ? null : <span className="plugin-section-note">{note}</span>}
                <span className="plugin-section-space" />
                {scope === "folder" ? <FolderMenu folder={folder} folders={folders} onPick={onPickFolder} /> : null}
                {scope === "builtin" ? (
                    <button
                        type="button"
                        className="plugin-section-toggle"
                        aria-expanded={open}
                        aria-label="Built in"
                        data-plugin-section-toggle="builtin"
                        onClick={onToggle}
                    >
                        <ChevronDownIcon />
                    </button>
                ) : null}
            </div>
            {open ? (
                items.length === 0 ? (
                    <div className="plugin-empty-row">
                        <span className="plugin-tile"><FolderIcon /></span>
                        <p>{pluginSectionEmpty(scope, kind, folderLabel)}</p>
                    </div>
                ) : (
                    <>
                        <ul className="plugins-grid">
                            {shown.map((item) => (
                                <PluginRow
                                    key={item.key}
                                    item={item}
                                    listing={listingFor(item)}
                                    folder={folder}
                                    home={home}
                                    onOpen={() => onOpen(item)}
                                    onMenu={(point) => onMenu(item, point)}
                                />
                            ))}
                        </ul>
                        {more === undefined ? null : (
                            <button type="button" className="plugins-more" data-plugin-see-more={scope} onClick={onExpand}>
                                {more}
                            </button>
                        )}
                    </>
                )
            ) : null}
        </section>
    );
}
