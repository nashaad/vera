import { randomUUID } from "node:crypto";
import type { DirectoryMatch } from "../providers/model-directory.ts";
import { connectHost } from "./connection.ts";

export interface ProviderDirectoryAnswer {
    readonly matches: readonly DirectoryMatch[];
    readonly total: number;
}

export async function searchProviderDirectoryThroughHost(socketPath: string, query: string): Promise<ProviderDirectoryAnswer> {
    const connection = await connectHost({ socketPath });
    try {
        const requestId = randomUUID();
        await connection.send({ type: "provider_directory", request_id: requestId, query });
        const response = await connection.receiveWithin(10_000, "The host did not search providers") as Record<string, unknown>;
        if (response.request_id !== requestId) throw new Error("Invalid provider response");
        if (response.type === "provider_request_failed") throw new Error(String(response.reason));
        if (response.type !== "provider_directory_result" || !Array.isArray(response.matches) || typeof response.total !== "number") {
            throw new Error("Invalid provider response");
        }
        return { matches: response.matches as DirectoryMatch[], total: response.total };
    } finally { connection.close(); }
}
