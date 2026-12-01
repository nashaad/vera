import { execFile } from "node:child_process";
import { hostname, userInfo } from "node:os";

export interface ArcDefaults {
    readonly account: string;
    readonly place: string;
}

export interface ArcDeviceSource {
    readonly platform: NodeJS.Platform;
    userName(): string;
    deviceName(): string;
    modelName(): Promise<string | undefined>;
}

export function normalizeArcName(value: string, fallback: string, prefix: string): string {
    let name = value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (name.length === 0) return fallback;
    if (!/^[a-z]/.test(name)) name = `${prefix}${name}`;
    return name.slice(0, 16);
}

export function defaultArcPlace(modelName: string | undefined, deviceName: string): string {
    const model = (modelName ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (model.startsWith("macbookpro")) return "mbp";
    if (model.startsWith("macbookair")) return "mba";
    if (model.startsWith("macmini")) return "mini";
    if (model.startsWith("macstudio")) return "studio";
    if (model.startsWith("imac")) return "imac";
    const firstWord = deviceName.match(/[\p{L}\p{N}]+/u)?.[0] ?? "";
    return normalizeArcName(firstWord, "place", "p");
}

export async function readArcDefaults(source: ArcDeviceSource = systemArcDevice()): Promise<ArcDefaults> {
    const account = normalizeArcName(source.userName(), "user", "u");
    const deviceName = source.deviceName();
    const modelName = source.platform === "darwin" ? await source.modelName() : undefined;
    return { account, place: defaultArcPlace(modelName, deviceName) };
}

function systemArcDevice(): ArcDeviceSource {
    return {
        platform: process.platform,
        userName: () => userInfo().username,
        deviceName: hostname,
        modelName: readMacModelName,
    };
}

function readMacModelName(): Promise<string | undefined> {
    return new Promise((resolve) => {
        execFile(
            "/usr/sbin/system_profiler",
            ["SPHardwareDataType", "-json"],
            { encoding: "utf8", timeout: 3_000, maxBuffer: 64 * 1_024 },
            (error, stdout) => {
                if (error !== null) {
                    resolve(undefined);
                    return;
                }
                try {
                    const data: unknown = JSON.parse(stdout);
                    const hardware = typeof data === "object" && data !== null
                        ? (data as Record<string, unknown>).SPHardwareDataType
                        : undefined;
                    const first = Array.isArray(hardware) ? hardware[0] : undefined;
                    const name = typeof first === "object" && first !== null
                        ? (first as Record<string, unknown>).machine_name
                        : undefined;
                    resolve(typeof name === "string" && name.trim().length > 0 ? name : undefined);
                } catch {
                    resolve(undefined);
                }
            },
        );
    });
}
