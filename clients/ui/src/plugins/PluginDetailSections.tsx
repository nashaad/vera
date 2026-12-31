import { useState, type ReactNode } from "react";

import { ArrowRightIcon, BlocksIcon, GlobeIcon } from "../components/Icons.tsx";
import { listingSkills, type PluginListing } from "./catalog.ts";
import { seeMoreLabel } from "./items.ts";
import { ItemIcon } from "./ItemIcon.tsx";
import { itemName } from "./itemNames.ts";

const FIRST_SKILLS = 5;

function Section({ title, count, children }: { readonly title: string; readonly count?: number; readonly children: ReactNode }) {
    return (
        <section className="plugin-detail-section">
            <div className="plugin-detail-section-head">
                <h2>{title}</h2>
                {count === undefined ? null : <span className="plugin-detail-count">{count}</span>}
            </div>
            {children}
        </section>
    );
}

function Row({ name, description }: { readonly name: string; readonly description: string }) {
    return (
        <div className="plugin-detail-row">
            <ItemIcon name={name} />
            <span className="plugin-detail-row-body">
                <strong>{name}</strong>
                <span>{description}</span>
            </span>
        </div>
    );
}

export function PluginPrompts({ listing, onStart }: { readonly listing: PluginListing; readonly onStart: (text: string) => void }) {
    const name = itemName(listing.name);
    return (
        <div className="plugin-banner">
            {listing.prompts.map((prompt) => (
                <div className="plugin-prompt" key={prompt.text}>
                    <span className="plugin-prompt-app" style={{ color: prompt.accent }}>
                        <BlocksIcon />
                        {name}
                    </span>
                    <span className="plugin-prompt-text">{prompt.text}</span>
                    <button
                        type="button"
                        className="plugin-prompt-go"
                        aria-label={`Start a chat with: ${prompt.text}`}
                        onClick={() => onStart(prompt.text)}
                    >
                        <ArrowRightIcon />
                    </button>
                </div>
            ))}
        </div>
    );
}

function Skills({ listing }: { readonly listing: PluginListing }) {
    const [expanded, setExpanded] = useState(false);
    const skills = listingSkills(listing);
    const shown = expanded ? skills : skills.slice(0, FIRST_SKILLS);
    return (
        <Section title="Skills" count={skills.length}>
            {shown.map((skill) => (
                <Row key={skill.name} name={itemName(skill.name)} description={skill.description} />
            ))}
            {skills.length > FIRST_SKILLS && !expanded ? (
                <button type="button" className="plugin-see-more" onClick={() => setExpanded(true)}>
                    {seeMoreLabel(skills.slice(FIRST_SKILLS).map((skill) => itemName(skill.name)))}
                </button>
            ) : null}
        </Section>
    );
}

export function PluginContents({ listing }: { readonly listing: PluginListing }) {
    return (
        <>
            <Section title="Apps" count={1}>
                <Row name={itemName(listing.app.name)} description={listing.app.description} />
            </Section>

            <Section title="MCP servers" count={listing.mcp.length}>
                {listing.mcp.map((entry) => (
                    <Row key={entry.name} name={itemName(entry.name)} description={`${entry.transport}${entry.signIn ? " · Needs sign-in" : ""}`} />
                ))}
            </Section>

            <Skills listing={listing} />
        </>
    );
}

function linkEntries(listing: PluginListing): readonly (readonly [string, string])[] {
    const entries: readonly (readonly [string, string | undefined])[] = [
        ["Website", listing.links.website],
        ["Privacy Policy", listing.links.privacy],
        ["Terms of Service", listing.links.terms],
    ];
    const present: [string, string][] = [];
    for (const [label, url] of entries) {
        if (typeof url === "string" && url.length > 0) present.push([label, url]);
    }
    return present;
}

export function PluginInformation({ listing, version, onOpenLink }: {
    readonly listing: PluginListing;
    readonly version: string;
    readonly onOpenLink: (url: string) => void;
}) {
    const links = linkEntries(listing);
    return (
        <Section title="Information">
            <dl className="plugin-info">
                <dt>Capabilities</dt><dd>{listing.capabilities.join(", ")}</dd>
                <dt>Developer</dt><dd>{listing.publisher}</dd>
                <dt>Category</dt><dd>{listing.category}</dd>
                <dt>Version</dt><dd>{version}</dd>
                {links.length > 0 ? (
                    <>
                        <dt>Links</dt>
                        <dd className="plugin-links">
                            {links.map(([label, url]) => (
                                <button
                                    key={label}
                                    type="button"
                                    className="plugin-link"
                                    onClick={() => onOpenLink(url)}
                                >
                                    <GlobeIcon />
                                    {label}
                                </button>
                            ))}
                        </dd>
                    </>
                ) : null}
            </dl>
            <p className="plugin-notice">{listing.notice}</p>
        </Section>
    );
}
