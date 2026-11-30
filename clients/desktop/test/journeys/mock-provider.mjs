import { createServer } from "node:http";

export async function startMockProvider({ expectedKey } = {}) {
    const queue = [];
    const authResults = [];
    const requests = [];
    const sockets = new Set();
    const gates = new Set();
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, "http://127.0.0.1").pathname;
        if (request.method === "GET" && path === "/v1/models") {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ object: "list", data: [{ id: "crow", object: "model", created: 1, owned_by: "local" }] }));
            return;
        }
        if (request.method !== "POST" || path !== "/v1/chat/completions") {
            response.writeHead(404).end();
            return;
        }
        if (expectedKey !== undefined) {
            const valid = request.headers.authorization === `Bearer ${expectedKey}`;
            authResults.push(valid);
            if (!valid) {
                response.writeHead(401, { "content-type": "application/json" });
                response.end(JSON.stringify({ error: { message: "Trial invalid API key" } }));
                return;
            }
        }
        let body = "";
        for await (const part of request) {
            body += part;
            if (body.length > 8 * 1024 * 1024) {
                response.writeHead(413).end();
                return;
            }
        }
        let payload;
        try { payload = JSON.parse(body); } catch { response.writeHead(400).end(); return; }
        requests.push(payload);
        const user = [...(payload.messages ?? [])].reverse().find((message) => message.role === "user");
        const text = JSON.stringify(user?.content ?? "");
        const verification = text.match(/Reply with exactly: ([\w-]+)/);
        const probe = text.match(/Call (\w+) with value (\w+)/);
        const index = queue.findIndex((entry) => (entry.userText === undefined || text.includes(entry.userText))
            && (entry.toolCallId === undefined || (payload.messages ?? []).some((message) => message.role === "tool" && message.tool_call_id === entry.toolCallId)));
        const title = JSON.stringify(payload.messages ?? []).includes("Write a title for this conversation in six words or fewer");
        const item = title ? { text: "Crow Journey" }
            : verification ? { text: verification[1] }
            : probe ? { toolCalls: [{ name: probe[1], arguments: { value: probe[2] } }] }
                : text.includes("Reply with one word.") ? { text: "crow" }
                    : index < 0 ? undefined : queue.splice(index, 1)[0];
        if (!item) {
            response.writeHead(500, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: { message: "No scripted response" } }));
            return;
        }
        if (item.status) {
            response.writeHead(item.status, { "content-type": "application/json" });
            response.end(JSON.stringify({ error: { message: item.message ?? "Scripted error" } }));
            return;
        }
        const calls = (item.toolCalls ?? []).map((call, index) => ({
            id: call.id ?? `call-${index}`, type: "function",
            function: { name: call.name, arguments: typeof call.arguments === "string" ? call.arguments : JSON.stringify(call.arguments ?? {}) },
        }));
        const finish = calls.length ? "tool_calls" : "stop";
        const base = { id: "chatcmpl-crow", created: 1, model: payload.model ?? "crow" };
        if (!payload.stream) {
            response.writeHead(200, { "content-type": "application/json" });
            response.end(JSON.stringify({ ...base, object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: item.text ?? null, ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
            return;
        }
        response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
        const chunks = item.chunks ?? (item.text === undefined ? [] : [item.text]);
        const emit = (delta, reason = null) => response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`);
        emit({ role: "assistant" });
        if (calls.length) emit({ tool_calls: calls.map((call, index) => ({ index, ...call })) });
        for (let index = 0; index < chunks.length; index += 1) {
            const chunk = chunks[index];
            if (index > 0 && item.gate && chunks[index - 1] === item.gateAfter) {
                item.gate.reached();
                await item.gate.wait;
            }
            if (item.delayMs) await new Promise((resolve) => setTimeout(resolve, item.delayMs));
            if (response.destroyed) return;
            emit({ content: chunk });
        }
        emit({}, finish);
        response.end("data: [DONE]\n\n");
    });
    server.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
    await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    const port = server.address().port;
    return {
        url: `http://127.0.0.1:${port}/v1`,
        requests,
        authResults,
        enqueue: (...items) => queue.push(...items),
        gate: () => {
            let release;
            let reached;
            const wait = new Promise((resolve) => { release = resolve; });
            const blocked = new Promise((resolve) => { reached = resolve; });
            gates.add(release);
            return { wait, release: () => { gates.delete(release); release(); }, reached, blocked };
        },
        offline: async () => {
            for (const socket of sockets) socket.destroy();
            if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        },
        online: async () => {
            if (!server.listening) await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
        },
        close: async () => {
            for (const release of gates) release();
            gates.clear();
            for (const socket of sockets) socket.destroy();
            if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        },
    };
}
