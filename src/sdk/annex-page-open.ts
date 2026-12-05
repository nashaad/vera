export type VeraPageArea = "center" | "rightPane";

export function isVeraPageArea(value: unknown): value is VeraPageArea {
    return value === "center" || value === "rightPane";
}

export interface VeraAnnexPageTarget {
    readonly extensionId: string;
    readonly pageId: string;
    readonly query?: Readonly<Record<string, string>>;
    readonly preferredArea?: VeraPageArea;
}

const encoder = new TextEncoder();

export function pageTargetQuery(value: unknown): string | undefined {
    try {
        if (value === undefined) return "";
        if (value === null || typeof value !== "object") return undefined;
        const prototype = Object.getPrototypeOf(value);
        if (prototype !== Object.prototype && prototype !== null) return undefined;
        const keys = Reflect.ownKeys(value);
        if (keys.length > 32 || keys.some((key) => typeof key !== "string")) return undefined;
        const params = new URLSearchParams();
        for (const key of keys as string[]) {
            const property = Object.getOwnPropertyDescriptor(value, key);
            if (property === undefined || !property.enumerable || !("value" in property) || typeof property.value !== "string") return undefined;
            if (encoder.encode(key).length > 128 || encoder.encode(property.value).length > 4096) return undefined;
            params.append(key, property.value);
        }
        const query = params.toString();
        return encoder.encode(query).length <= 8192 ? query : undefined;
    } catch {
        return undefined;
    }
}
