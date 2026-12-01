interface IdentifiedRow {
    id: string | number;
}

interface ProjectRow {
    key: number;
}

interface EventRow {
    seq: number;
}

interface VersionRow {
    version: number;
}

export function identifiedRowKey(row: IdentifiedRow): string | number {
    return row.id;
}

export function projectRowKey(row: ProjectRow): number {
    return row.key;
}

export function eventRowKey(row: EventRow): number {
    return row.seq;
}

export function versionRowKey(row: VersionRow): number {
    return row.version;
}
