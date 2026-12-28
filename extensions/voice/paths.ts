import { join } from "node:path";

// Downloaded voice models live in the extension's profile storage, so
// `rm -rf ~/.vera` removes them and the core profile layout stays unchanged.
export function voiceModelsDirectoryIn(storageRoot: string): string {
    return join(storageRoot, "models");
}

export function voiceModelDirectoryIn(storageRoot: string, modelId: string): string {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(modelId)) throw new Error(`Invalid voice model id: ${modelId}`);
    return join(voiceModelsDirectoryIn(storageRoot), modelId);
}
