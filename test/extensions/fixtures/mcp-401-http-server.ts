// A minimal streamable-HTTP MCP server that rejects any bearer token other than
// the one the test declares valid, for exercising the refresh-on-401 path.

import { createServer, type Server } from "node:http";

export interface UnauthorizedFixture {
    readonly url: string;
    readonly requests: { readonly authorization: string | undefined }[];
    readonly close: () => void;
}

export function startUnauthorizedFixture(options: {
    readonly valid: () => string;
}): Promise<UnauthorizedFixture> {
    const requests: { readonly authorization: string | undefined }[] = [];
    const server: Server = createServer((request, response) => {
        let body = "";
        request.on("data", (chunk: string | Buffer) => {
            body += chunk.toString();
        });
        request.on("end", () => {
            const authorization = request.headers.authorization;
            requests.push({ authorization });
            if (authorization !== `Bearer ${options.valid()}`) {
                response
                    .writeHead(401, { "content-type": "application/json" })
                    .end(JSON.stringify({ error: "unauthorized" }));
                return;
            }
            let message: { id?: unknown; method?: string } = {};
            try {
                message = JSON.parse(body) as typeof message;
            } catch {
                response.writeHead(400).end();
                return;
            }
            if (message.id === undefined) {
                response.writeHead(202).end();
                return;
            }
            const reply = (result: unknown): void => {
                response
                    .writeHead(200, { "content-type": "application/json" })
                    .end(JSON.stringify({
                        jsonrpc: "2.0",
                        id: message.id,
                        result,
                    }));
            };
            switch (message.method) {
                case "initialize":
                    reply({
                        protocolVersion: "2025-06-18",
                        capabilities: {},
                        serverInfo: { name: "unauthorized-fixture", version: "0" },
                    });
                    return;
                case "tools/list":
                    reply({
                        tools: [{
                            name: "echo",
                            description: "Echo.",
                            inputSchema: { type: "object", properties: {} },
                        }],
                    });
                    return;
                case "prompts/list":
                    reply({ prompts: [] });
                    return;
                case "tools/call":
                    reply({ content: [{ type: "text", text: "ok" }] });
                    return;
                default:
                    response
                        .writeHead(200, { "content-type": "application/json" })
                        .end(JSON.stringify({
                            jsonrpc: "2.0",
                            id: message.id,
                            error: { code: -32601, message: "no such method" },
                        }));
            }
        });
    });
    return new Promise((resolve) => {
        server.listen(0, "127.0.0.1", () => {
            const address = server.address() as { port: number };
            resolve({
                url: `http://127.0.0.1:${address.port}/mcp`,
                requests,
                close: () => {
                    server.closeAllConnections?.();
                    server.close();
                },
            });
        });
    });
}
