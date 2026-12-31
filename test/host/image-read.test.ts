import { tmpdir } from "node:os";
import { expect } from "bun:test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { IMAGE_ATTACHMENT_LIMITS } from "../../src/attachments/image.ts";
import { ImageAttachmentService } from "../../src/attachments/service.ts";
import { resumeAgentThroughHost } from "../../src/host/agent-start-client.ts";
import type { AttachedAgentClient } from "../../src/host/attached-client.ts";
import { CLIENT_CAPABILITIES, HOST_CAPABILITY_AGENT_IMAGE_READ } from "../../src/host/capabilities.ts";
import { ImageReadRequestError } from "../../src/host/image-read-requests.ts";
import { attachReconnectingAgent } from "../../src/host/reconnecting-agent-client.ts";
import { startResidentHost, type ResidentHost } from "../../src/host/runtime.ts";
import { thisProcessBuildId } from "../../src/release/stamp.ts";
import { SessionStore } from "../../src/store/session-store.ts";
import { socketTest } from "../support/socket-probe.ts";

socketTest("an attached client reads only its own session's images", async () => {
    await mkdir(join(tmpdir(), "vera-dev"), { recursive: true });
    const home = await mkdtemp(join(tmpdir(), "vera-dev", "image-read-"));
    const directory = join(home, "runtime", "sessions");
    let host: ResidentHost | undefined;
    const clients: AttachedAgentClient[] = [];
    try {
        await mkdir(directory, { recursive: true });
        const crow = await seedSession(directory, home, "crow");
        const small = await crow.images.attach(Uint8Array.from([1, 2, 3]), "small.png");
        const large = await crow.images.attach(
            new Uint8Array(IMAGE_ATTACHMENT_LIMITS.maxBytes).fill(7),
            "large.png",
        );
        const lost = await crow.images.attach(Uint8Array.from([4, 5]), "lost.png");
        await rm(join(`${crow.path}.attachments`, lost.id));
        const rook = await seedSession(directory, home, "rook");
        const other = await rook.images.attach(Uint8Array.from([9]), "other.png");

        host = await startResidentHost({
            home, processWorker: true, processWorkerCount: 1, skipStartupDiscovery: true,
            config: {
                schema_version: 1, provider: "stub", model: "stub-model", approval_mode: "ask", curated_models_url: "",
                providers: { stub: { protocol: "openai-chat", base_url: "http://127.0.0.1:1/v1", credential: "none" } },
            },
        });
        const ready = await resumeAgentThroughHost(host.server.socketPath, crow.path);
        const attach = async (capabilities: readonly string[]) => {
            const client = await attachReconnectingAgent({
                socketPath: () => host!.server.socketPath,
                agentId: ready.id,
                buildId: thisProcessBuildId(),
                interactive: true,
                clientId: "image-read-test",
                failOnDisconnect: true,
                requestedCapabilities: capabilities,
                initialLocation: ready.location!,
            });
            clients.push(client);
            expect((await client.receive(AbortSignal.timeout(15_000))).type).toBe("history");
            return client;
        };

        const client = await attach(CLIENT_CAPABILITIES);
        expect(client.supportsHostCapability(HOST_CAPABILITY_AGENT_IMAGE_READ)).toBe(true);
        expect(await client.readImageAttachment(small.id)).toEqual({ mediaType: "image/png", dataBase64: "AQID" });

        const started = performance.now();
        const read = await client.readImageAttachment(large.id);
        console.log(`largest image read: ${Math.round(performance.now() - started)} ms`);
        expect(Buffer.from(read.dataBase64, "base64").byteLength).toBe(IMAGE_ATTACHMENT_LIMITS.maxBytes);

        await expectFailure(client.readImageAttachment("no-such-image"), "not_found");
        await expectFailure(client.readImageAttachment(other.id), "not_found");
        await expectFailure(client.readImageAttachment("../crow.jsonl"), "not_found");
        await expectFailure(client.readImageAttachment(lost.id), "missing_file");
        // The connection still serves requests after the failures.
        expect((await client.readImageAttachment(small.id)).dataBase64).toBe("AQID");

        const older = await attach(
            CLIENT_CAPABILITIES.filter((name) => name !== HOST_CAPABILITY_AGENT_IMAGE_READ),
        );
        await expect(older.readImageAttachment(small.id)).rejects.toThrow("does not support image reads");
    } finally {
        for (const client of clients) client.close();
        await host?.close();
        await rm(home, { recursive: true, force: true });
    }
}, 60_000);

async function seedSession(directory: string, cwd: string, sessionId: string) {
    const path = join(directory, `${sessionId}.jsonl`);
    const store = await SessionStore.create(path, { sessionId, cwd });
    const images = new ImageAttachmentService(
        store,
        IMAGE_ATTACHMENT_LIMITS,
        async () => ({ mediaType: "image/png", width: 2, height: 3 }),
    );
    return { path, images };
}

async function expectFailure(read: Promise<unknown>, reason: string): Promise<void> {
    const error = await read.then(() => undefined, (failure: unknown) => failure);
    expect(error).toBeInstanceOf(ImageReadRequestError);
    expect((error as ImageReadRequestError).reason).toBe(reason as ImageReadRequestError["reason"]);
}
