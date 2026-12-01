import { SQLiteError } from "bun:sqlite";
import type { Database, SQLQueryBindings, Statement } from "bun:sqlite";
import { ArcStoreError } from "./errors.ts";

function sourceRead<T>(path: string, read: () => T): T {
    try {
        return read();
    } catch (error) {
        if (error instanceof SQLiteError && (error.code === "SQLITE_NOTADB" || error.code === "SQLITE_CORRUPT"
            || error.code?.startsWith("SQLITE_CORRUPT_")
            || (error.code === "SQLITE_ERROR" && /^no such (table|column): /.test(error.message)))) {
            throw new ArcStoreError("invalid_request", `${path} is not an Arc database this version can import.`);
        }
        throw error;
    }
}

class SourceStatement<Row, Params extends SQLQueryBindings[]> {
    constructor(private readonly statement: Statement<Row, Params>, private readonly path: string) {}

    get(...params: Params): Row | null {
        return sourceRead(this.path, () => this.statement.get(...params));
    }

    *iterate(...params: Params): IterableIterator<Row> {
        const rows = sourceRead(this.path, () => this.statement.iterate(...params));
        try {
            while (true) {
                const next = sourceRead(this.path, () => rows.next());
                if (next.done) return;
                yield next.value;
            }
        } finally {
            rows.return?.();
        }
    }
}

export class ImportSource {
    constructor(private readonly db: Database, private readonly path = "Arc source") {}

    query<Row = unknown, Params extends SQLQueryBindings[] = SQLQueryBindings[]>(sql: string): SourceStatement<Row, Params> {
        const statement = sourceRead(this.path, () => this.db.query<Row, Params>(sql));
        return new SourceStatement<Row, Params>(statement as unknown as Statement<Row, Params>, this.path);
    }

    exec(sql: string): void {
        sourceRead(this.path, () => this.db.exec(sql));
    }
}
