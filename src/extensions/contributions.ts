import { EXTENSION_PAGE_ID_PATTERN, isExtensionId } from "./extension-id.ts";

export const CONTRIBUTION_KINDS = ["watches", "sidecars", "skills", "pages"] as const;

export type ContributionKind = typeof CONTRIBUTION_KINDS[number];

export const WATCH_FLOOD_POLICIES = ["shed", "quarantine"] as const;

export type WatchFloodPolicy = typeof WATCH_FLOOD_POLICIES[number];

export type JsonValue =
    | null
    | boolean
    | number
    | string
    | readonly JsonValue[]
    | JsonObject;

export interface JsonObject {
    readonly [key: string]: JsonValue;
}

export interface WatchContribution {
    readonly id: string;
    readonly source_family: string;
    readonly config: JsonObject;
    readonly address?: string;
    readonly flood: WatchFloodPolicy;
}

export interface SidecarContribution {
    readonly id: string;
    readonly command: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly cwd?: string;
    readonly restart: boolean;
}

/** A page the page server serves. `server` and `browser` are relative module paths. `pane` gives the page its own pane in a window. */
export interface PageContribution {
    readonly id: string;
    readonly label: string;
    readonly server: string;
    readonly browser: string;
    readonly pane?: true;
    readonly editor_for?: string;
    readonly preferred_area?: "center" | "rightPane";
    // "library" lists the page on the Library page instead of the sidebar.
    readonly place?: "library";
    readonly layout?: "full";
    readonly library?: PageLibraryContribution;
}

export interface PageLibraryContribution {
    // A route the page serves; it lists the page's items in the Library.
    readonly items?: string;
    readonly new?: PageLibraryNewContribution;
    // Routes the page serves for one item: delete posts `{ id }`, star posts `{ id, starred }`.
    readonly delete?: string;
    readonly star?: string;
}

export interface PageLibraryNewContribution {
    readonly label: string;
    readonly query: Readonly<Record<string, string>>;
}

export interface ExtensionContributions {
    readonly watches: readonly WatchContribution[];
    readonly sidecars: readonly SidecarContribution[];
    // Skill directories relative to the extension directory.
    readonly skills: readonly string[];
    readonly pages: readonly PageContribution[];
}

export const EMPTY_EXTENSION_CONTRIBUTIONS: ExtensionContributions = Object
    .freeze({
        watches: Object.freeze([]) as readonly WatchContribution[],
        sidecars: Object.freeze([]) as readonly SidecarContribution[],
        skills: Object.freeze([]) as readonly string[],
        pages: Object.freeze([]) as readonly PageContribution[],
    });

export class ExtensionContributionError extends Error {
    readonly extensionId: string;

    constructor(extensionId: string, detail: string) {
        super(`Extension ${extensionId} declares an invalid contribution: ${detail}`);
        this.name = "ExtensionContributionError";
        this.extensionId = extensionId;
    }
}

export function canonicalWatchId(extensionId: string, localId: string): string {
    return `${extensionId}/${localId}`;
}

export function canonicalSidecarId(
    extensionId: string,
    localId: string,
): string {
    return `${extensionId}/${localId}`;
}

export function parseExtensionContributions(
    value: unknown,
    extensionId: string,
): ExtensionContributions {
    if (value === undefined) {
        return EMPTY_EXTENSION_CONTRIBUTIONS;
    }
    if (!isPlainObject(value)) {
        throw new ExtensionContributionError(
            extensionId,
            "contributes must be an object keyed by contribution kind",
        );
    }

    for (const kind of Object.keys(value)) {
        if (!(CONTRIBUTION_KINDS as readonly string[]).includes(kind)) {
            throw new ExtensionContributionError(
                extensionId,
                `unknown contribution kind "${kind}"`,
            );
        }
    }

    return {
        watches: parseWatchContributions(value.watches, extensionId),
        sidecars: parseSidecarContributions(value.sidecars, extensionId),
        skills: parseSkillContributions(value.skills, extensionId),
        pages: parsePageContributions(value.pages, extensionId),
    };
}

const PAGE_ID_PATTERN = EXTENSION_PAGE_ID_PATTERN;
const MAX_PAGE_LABEL_LENGTH = 40;
const MAX_LIBRARY_QUERY_KEYS = 8;
const PAGE_ROUTE_PATTERN = /^[a-z0-9][a-z0-9/_-]*$/i;

/** A route name a page serves under its api/ path. */
export function isPageRoutePath(path: string): boolean {
    return PAGE_ROUTE_PATTERN.test(path) && !path.split("/").includes("..");
}

function parsePageContributions(
    value: unknown,
    extensionId: string,
): readonly PageContribution[] {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        throw new ExtensionContributionError(
            extensionId,
            "contributes.pages must be an array",
        );
    }
    const pages: PageContribution[] = [];
    for (const entry of value) {
        if (!isPlainObject(entry)) {
            throw new ExtensionContributionError(
                extensionId,
                "a page contribution must be an object",
            );
        }
        const {
            id,
            label,
            server,
            browser,
            pane,
            editor_for: editorFor,
            preferred_area: preferredArea,
            place,
            layout,
            library: libraryValue,
        } = entry;
        if (typeof id !== "string" || !PAGE_ID_PATTERN.test(id)) {
            throw new ExtensionContributionError(
                extensionId,
                `a page id must match ${PAGE_ID_PATTERN.source}`,
            );
        }
        if (pages.some((page) => page.id === id)) {
            throw new ExtensionContributionError(
                extensionId,
                `duplicate page id "${id}"`,
            );
        }
        if (
            typeof label !== "string"
            || label.trim().length === 0
            || label.trim().length > MAX_PAGE_LABEL_LENGTH
        ) {
            throw new ExtensionContributionError(
                extensionId,
                `page "${id}" needs a label of 1 to ${MAX_PAGE_LABEL_LENGTH} characters`,
            );
        }
        if (pane !== undefined && typeof pane !== "boolean") {
            throw new ExtensionContributionError(
                extensionId,
                `page "${id}" pane must be true or false`,
            );
        }
        if (editorFor !== undefined && (typeof editorFor !== "string" || !isExtensionId(editorFor))) {
            throw new ExtensionContributionError(
                extensionId,
                `page "${id}" editor_for must be an extension id`,
            );
        }
        if (preferredArea !== undefined && preferredArea !== "center" && preferredArea !== "rightPane") {
            throw new ExtensionContributionError(extensionId, `page "${id}" preferred_area must be center or rightPane`);
        }
        if (place !== undefined && place !== "library") {
            throw new ExtensionContributionError(extensionId, `page "${id}" place must be library`);
        }
        if (layout !== undefined && layout !== "full") {
            throw new ExtensionContributionError(extensionId, `page "${id}" layout must be full`);
        }
        const library = parseLibraryContribution(libraryValue, id, place, extensionId);
        pages.push(Object.freeze({
            id,
            label: label.trim(),
            server: pageModulePath(server, id, "server", extensionId),
            browser: pageModulePath(browser, id, "browser", extensionId),
            ...(pane === true ? { pane: true as const } : {}),
            ...(editorFor === undefined ? {} : { editor_for: editorFor }),
            ...(preferredArea === undefined ? {} : { preferred_area: preferredArea }),
            ...(place === undefined ? {} : { place }),
            ...(layout === undefined ? {} : { layout }),
            ...(library === undefined ? {} : { library }),
        }));
    }
    return Object.freeze(pages);
}

function parseLibraryContribution(
    value: unknown,
    pageId: string,
    place: unknown,
    extensionId: string,
): PageLibraryContribution | undefined {
    if (value === undefined) {
        return undefined;
    }
    const fail = (detail: string): never => {
        throw new ExtensionContributionError(extensionId, `page "${pageId}" ${detail}`);
    };
    if (place !== "library") {
        return fail("library needs place library");
    }
    if (!isPlainObject(value)) {
        return fail("library must be an object");
    }
    rejectUnknownLibraryKeys(value, ["items", "new", "delete", "star"], `page "${pageId}" library`, extensionId);
    const { items, new: created, delete: removed, star } = value;
    const itemsRoute = libraryRouteField(items, "items", fail);
    const deleteRoute = libraryRouteField(removed, "delete", fail);
    const starRoute = libraryRouteField(star, "star", fail);
    const newItem = created === undefined ? undefined : parseLibraryNew(created, pageId, extensionId);
    return Object.freeze({
        ...(itemsRoute === undefined ? {} : { items: itemsRoute }),
        ...(newItem === undefined ? {} : { new: newItem }),
        ...(deleteRoute === undefined ? {} : { delete: deleteRoute }),
        ...(starRoute === undefined ? {} : { star: starRoute }),
    });
}

function libraryRouteField(
    value: unknown,
    field: string,
    fail: (detail: string) => never,
): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== "string" || !isPageRoutePath(value)) {
        return fail(`library.${field} must be a route name`);
    }
    return value;
}

function parseLibraryNew(
    value: unknown,
    pageId: string,
    extensionId: string,
): PageLibraryNewContribution {
    const fail = (detail: string): never => {
        throw new ExtensionContributionError(extensionId, `page "${pageId}" ${detail}`);
    };
    if (!isPlainObject(value)) {
        return fail("library.new must be an object");
    }
    rejectUnknownLibraryKeys(value, ["label", "query"], `page "${pageId}" library.new`, extensionId);
    const { label, query } = value;
    if (
        typeof label !== "string"
        || label.trim().length === 0
        || label.trim().length > MAX_PAGE_LABEL_LENGTH
    ) {
        return fail(`library.new needs a label of 1 to ${MAX_PAGE_LABEL_LENGTH} characters`);
    }
    if (query !== undefined && !isPlainObject(query)) {
        return fail("library.new.query must be an object of string values");
    }
    const entries = Object.entries(query ?? {});
    if (entries.length > MAX_LIBRARY_QUERY_KEYS) {
        return fail(`library.new.query takes at most ${MAX_LIBRARY_QUERY_KEYS} keys`);
    }
    if (entries.some(([, text]) => typeof text !== "string")) {
        return fail("library.new.query must be an object of string values");
    }
    return Object.freeze({
        label: label.trim(),
        query: Object.freeze(Object.fromEntries(entries)) as Readonly<Record<string, string>>,
    });
}

function rejectUnknownLibraryKeys(
    value: Record<string, unknown>,
    allowed: readonly string[],
    where: string,
    extensionId: string,
): void {
    for (const key of Object.keys(value)) {
        if (!allowed.includes(key)) {
            throw new ExtensionContributionError(extensionId, `${where} has an unknown field "${key}"`);
        }
    }
}

function pageModulePath(
    value: unknown,
    pageId: string,
    field: "server" | "browser",
    extensionId: string,
): string {
    if (
        typeof value !== "string"
        || value.trim().length === 0
        || value.startsWith("/")
        || value.split(/[\\/]/).includes("..")
    ) {
        throw new ExtensionContributionError(
            extensionId,
            `page "${pageId}" ${field} must be a relative file inside the extension`,
        );
    }
    return value.trim();
}

function parseSkillContributions(
    value: unknown,
    extensionId: string,
): readonly string[] {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        throw new ExtensionContributionError(
            extensionId,
            "contributes.skills must be an array",
        );
    }
    const directories: string[] = [];
    for (const entry of value) {
        if (
            typeof entry !== "string"
            || entry.trim().length === 0
            || entry.startsWith("/")
            || entry.split(/[\\/]/).includes("..")
        ) {
            throw new ExtensionContributionError(
                extensionId,
                "a skills contribution must be a relative directory inside the extension",
            );
        }
        const directory = entry.trim();
        if (directories.includes(directory)) {
            throw new ExtensionContributionError(
                extensionId,
                `duplicate skills directory "${directory}"`,
            );
        }
        directories.push(directory);
    }
    return Object.freeze(directories);
}

function parseSidecarContributions(
    value: unknown,
    extensionId: string,
): readonly SidecarContribution[] {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        throw new ExtensionContributionError(
            extensionId,
            "contributes.sidecars must be an array",
        );
    }

    const sidecars: SidecarContribution[] = [];
    const localIds = new Set<string>();
    for (const entry of value) {
        const sidecar = parseSidecarContribution(entry, extensionId);
        if (localIds.has(sidecar.id)) {
            throw new ExtensionContributionError(
                extensionId,
                `duplicate sidecar id "${sidecar.id}"`,
            );
        }
        localIds.add(sidecar.id);
        sidecars.push(sidecar);
    }
    return sidecars;
}

function parseSidecarContribution(
    value: unknown,
    extensionId: string,
): SidecarContribution {
    if (!isPlainObject(value)) {
        throw new ExtensionContributionError(
            extensionId,
            "a sidecar contribution must be an object",
        );
    }

    const id = value.id;
    if (typeof id !== "string" || !isWatchLocalId(id)) {
        throw new ExtensionContributionError(
            extensionId,
            `a sidecar id must match ${WATCH_LOCAL_ID_PATTERN.source}`,
        );
    }

    const command = value.command;
    if (
        !Array.isArray(command)
        || command.length === 0
        || command.some(
            (part) => typeof part !== "string" || part.trim().length === 0,
        )
    ) {
        throw new ExtensionContributionError(
            extensionId,
            `sidecar "${id}" command must be a non-empty array of non-empty strings`,
        );
    }

    const env = value.env === undefined
        ? EMPTY_SIDECAR_ENV
        : asStringRecord(value.env);
    if (env === undefined) {
        throw new ExtensionContributionError(
            extensionId,
            `sidecar "${id}" env must be an object of string values`,
        );
    }

    const cwd = value.cwd;
    if (
        cwd !== undefined
        && (typeof cwd !== "string" || cwd.trim().length === 0)
    ) {
        throw new ExtensionContributionError(
            extensionId,
            `sidecar "${id}" cwd must be a non-empty string`,
        );
    }

    const restart = value.restart ?? true;
    if (typeof restart !== "boolean") {
        throw new ExtensionContributionError(
            extensionId,
            `sidecar "${id}" restart must be a boolean`,
        );
    }

    return Object.freeze({
        id,
        command: Object.freeze([...command]) as readonly string[],
        env,
        ...(cwd === undefined ? {} : { cwd: cwd.trim() }),
        restart,
    });
}

function parseWatchContributions(
    value: unknown,
    extensionId: string,
): readonly WatchContribution[] {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        throw new ExtensionContributionError(
            extensionId,
            "contributes.watches must be an array",
        );
    }

    const watches: WatchContribution[] = [];
    const localIds = new Set<string>();
    for (const entry of value) {
        const watch = parseWatchContribution(entry, extensionId);
        if (localIds.has(watch.id)) {
            throw new ExtensionContributionError(
                extensionId,
                `duplicate watch id "${watch.id}"`,
            );
        }
        localIds.add(watch.id);
        watches.push(watch);
    }
    return watches;
}

function parseWatchContribution(
    value: unknown,
    extensionId: string,
): WatchContribution {
    if (!isPlainObject(value)) {
        throw new ExtensionContributionError(
            extensionId,
            "a watch contribution must be an object",
        );
    }

    const id = value.id;
    if (typeof id !== "string" || !isWatchLocalId(id)) {
        throw new ExtensionContributionError(
            extensionId,
            `a watch id must match ${WATCH_LOCAL_ID_PATTERN.source}`,
        );
    }

    const sourceFamily = value.source_family;
    if (typeof sourceFamily !== "string" || !isSourceFamily(sourceFamily)) {
        throw new ExtensionContributionError(
            extensionId,
            `watch "${id}" must declare a source_family matching ${SOURCE_FAMILY_PATTERN.source}`,
        );
    }

    const config = value.config === undefined
        ? EMPTY_WATCH_CONFIG
        : asJsonObject(value.config);
    if (config === undefined) {
        throw new ExtensionContributionError(
            extensionId,
            `watch "${id}" config must be an object of inert JSON values`,
        );
    }

    const address = value.address;
    if (
        address !== undefined
        && (typeof address !== "string" || address.trim().length === 0)
    ) {
        throw new ExtensionContributionError(
            extensionId,
            `watch "${id}" address must be a non-empty string`,
        );
    }

    const flood = value.flood ?? "shed";
    if (
        typeof flood !== "string"
        || !(WATCH_FLOOD_POLICIES as readonly string[]).includes(flood)
    ) {
        throw new ExtensionContributionError(
            extensionId,
            `watch "${id}" flood must be one of ${WATCH_FLOOD_POLICIES.join(", ")}`,
        );
    }

    return Object.freeze({
        id,
        source_family: sourceFamily,
        config,
        ...(address === undefined ? {} : { address: address.trim() }),
        flood: flood as WatchFloodPolicy,
    });
}

export const WATCH_CONFIG_OVERRIDE_KEY = "watches";

export function applyWatchConfigOverrides(
    contributions: ExtensionContributions,
    extensionConfig: unknown,
    extensionId: string,
): ExtensionContributions {
    if (!isPlainObject(extensionConfig)) {
        return contributions;
    }
    const overrides = extensionConfig[WATCH_CONFIG_OVERRIDE_KEY];
    if (overrides === undefined) {
        return contributions;
    }
    if (!isPlainObject(overrides)) {
        throw new ExtensionContributionError(
            extensionId,
            `config.${WATCH_CONFIG_OVERRIDE_KEY} must be an object keyed by watch id`,
        );
    }

    const declared = new Set(contributions.watches.map((watch) => watch.id));
    for (const localId of Object.keys(overrides)) {
        if (!declared.has(localId)) {
            throw new ExtensionContributionError(
                extensionId,
                `config.${WATCH_CONFIG_OVERRIDE_KEY} names watch "${localId}", which the manifest does not declare`,
            );
        }
    }

    return Object.freeze({
        sidecars: contributions.sidecars,
        skills: contributions.skills,
        pages: contributions.pages,
        watches: Object.freeze(
            contributions.watches.map((watch) => {
                const override = overrides[watch.id];
                if (override === undefined) {
                    return watch;
                }
                const parsed = asJsonObject(override);
                if (parsed === undefined) {
                    throw new ExtensionContributionError(
                        extensionId,
                        `config.${WATCH_CONFIG_OVERRIDE_KEY}."${watch.id}" must be an object of inert JSON values`,
                    );
                }
                return Object.freeze({
                    ...watch,
                    config: Object.freeze({ ...watch.config, ...parsed }),
                });
            }),
        ) as readonly WatchContribution[],
    });
}

export function stripWatchConfigOverrides(extensionConfig: unknown): unknown {
    if (
        !isPlainObject(extensionConfig)
        || extensionConfig[WATCH_CONFIG_OVERRIDE_KEY] === undefined
    ) {
        return extensionConfig;
    }
    const { [WATCH_CONFIG_OVERRIDE_KEY]: _removed, ...rest } = extensionConfig;
    return rest;
}

/** Shared by every watch that declares no config, so it must not be mutable. */
const EMPTY_WATCH_CONFIG: JsonObject = Object.freeze({});

/** Shared by every sidecar that declares no env, so it must not be mutable. */
const EMPTY_SIDECAR_ENV: Readonly<Record<string, string>> = Object.freeze({});

function asStringRecord(
    value: unknown,
): Readonly<Record<string, string>> | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }
    const result: Record<string, string> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (key === "__proto__" || typeof entry !== "string") {
            return undefined;
        }
        result[key] = entry;
    }
    return Object.freeze(result);
}

const WATCH_LOCAL_ID_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
const SOURCE_FAMILY_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function isWatchLocalId(value: string): boolean {
    return WATCH_LOCAL_ID_PATTERN.test(value);
}

function isSourceFamily(value: string): boolean {
    return SOURCE_FAMILY_PATTERN.test(value);
}

function asJsonObject(value: unknown): JsonObject | undefined {
    if (!isPlainObject(value)) {
        return undefined;
    }
    const result: Record<string, JsonValue> = {};
    for (const [key, entry] of Object.entries(value)) {
        if (key === "__proto__") {
            return undefined;
        }
        const json = asJsonValue(entry);
        if (json === undefined) {
            return undefined;
        }
        result[key] = json;
    }
    return Object.freeze(result);
}

function asJsonValue(value: unknown): JsonValue | undefined {
    if (value === null || typeof value === "boolean" || typeof value === "string") {
        return value;
    }
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : undefined;
    }
    if (Array.isArray(value)) {
        const items: JsonValue[] = [];
        for (const entry of value) {
            const json = asJsonValue(entry);
            if (json === undefined) {
                return undefined;
            }
            items.push(json);
        }
        return Object.freeze(items);
    }
    return asJsonObject(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
    return typeof value === "object"
        && value !== null
        && !Array.isArray(value);
}
