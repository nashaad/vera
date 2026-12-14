const ENV_REFERENCE = /^\{env:([A-Za-z_][A-Za-z0-9_]*)\}$/;

export function envReferenceName(value: string): string | undefined {
    return ENV_REFERENCE.exec(value)?.[1];
}

export class ConfigEnvReferenceError extends Error {
    readonly variable: string;
    readonly setting: string;

    constructor(variable: string, setting: string) {
        super(
            `Setting ${setting} references ${variable}, `
            + "which is not set in the host env file (machine/env in the Vera home)",
        );
        this.name = "ConfigEnvReferenceError";
        this.variable = variable;
        this.setting = setting;
    }
}

export function resolveConfigEnvReference(
    value: string,
    setting: string,
    env: Readonly<Record<string, string | undefined>> = process.env,
): string {
    const variable = envReferenceName(value);
    if (variable === undefined) return value;
    const resolved = env[variable];
    if (typeof resolved !== "string" || resolved.length === 0) {
        throw new ConfigEnvReferenceError(variable, setting);
    }
    return resolved;
}
