import { ArcStoreError } from "./errors.ts";
import { checkSavedFilterNameSize } from "./field-caps.ts";

function invalid(message: string): never {
    throw new ArcStoreError("invalid_request", message);
}

function plainObject(value: unknown, keys: readonly string[]): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) {
        return invalid("Invalid saved filter");
    }
    const result = value as Record<string, unknown>;
    for (const key of Reflect.ownKeys(result)) {
        if (typeof key !== "string" || !keys.includes(key)) return invalid("Invalid saved filter");
        const descriptor = Object.getOwnPropertyDescriptor(result, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor)) return invalid("Invalid saved filter");
    }
    for (const key of keys) {
        if (!Object.hasOwn(result, key)) return invalid("Invalid saved filter");
    }
    return result;
}

function properties(value: unknown): value is string[] {
    if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > 128) return false;
    for (const key of Reflect.ownKeys(value)) {
        if (key === "length") continue;
        if (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !descriptor.enumerable || !("value" in descriptor) || typeof descriptor.value !== "string") return false;
    }
    for (let index = 0; index < value.length; index++) {
        if (!Object.hasOwn(value, index)) return false;
    }
    return true;
}

function jsonSize(value: unknown, maxBytes: number): void {
    let size = 0;
    function add(bytes: number): void {
        size += bytes;
        if (size > maxBytes) throw new ArcStoreError("too_large", "Saved filter is too large");
    }
    function stringSize(value: string): void {
        add(2);
        for (const character of value) {
            const code = character.codePointAt(0)!;
            if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) add(2);
            else if (code < 32 || (code >= 0xd800 && code <= 0xdfff)) add(6);
            else if (code < 0x80) add(1);
            else if (code < 0x800) add(2);
            else if (code < 0x10000) add(3);
            else add(4);
        }
    }
    function visit(item: unknown): void {
        if (typeof item === "string") {
            stringSize(item);
        } else if (item === null) {
            add(4);
        } else if (typeof item === "boolean") {
            add(item ? 4 : 5);
        } else if (typeof item === "number" && Number.isFinite(item)) {
            add(String(item).length);
        } else if (Array.isArray(item)) {
            add(2);
            for (let index = 0; index < item.length; index++) {
                if (index > 0) add(1);
                visit(item[index]);
            }
        } else if (item && typeof item === "object") {
            add(2);
            let first = true;
            for (const [key, nested] of Object.entries(item)) {
                if (!first) add(1);
                first = false;
                stringSize(key);
                add(1);
                visit(nested);
            }
        } else {
            invalid("Invalid saved filter JSON");
        }
    }
    visit(value);
}

export function validateSavedFilter(value: unknown, validateFilter: (filter: unknown) => void): void {
    const input = plainObject(value, ["name", "filter", "view"]);
    if (typeof input.name !== "string" || !input.name.trim()) return invalid("Invalid filter name");
    checkSavedFilterNameSize(input.name.trim());
    validateFilter(input.filter);
    jsonSize(input.filter, 65536);
    const view = plainObject(input.view, ["layout", "groupBy", "order", "properties"]);
    if ((view.layout !== "list" && view.layout !== "board")
        || (view.groupBy !== null && typeof view.groupBy !== "string")
        || typeof view.order !== "string" || !properties(view.properties)) {
        return invalid("Invalid saved filter view");
    }
    jsonSize(view, 4096);
    if ((typeof view.groupBy === "string" && !view.groupBy.trim()) || !view.order.trim()
        || view.properties.some(property => !property.trim())) {
        return invalid("Invalid saved filter view");
    }
}
