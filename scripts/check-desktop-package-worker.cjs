const { EventEmitter } = require("node:events");

const port = new EventEmitter();
port.postMessage = (message) => {
    if (message.type === "result") {
        console.log(JSON.stringify(message));
        process.exit(0);
    }
};
process.parentPort = port;
global.fetch = async () => new Response(JSON.stringify({ format: 1, extensions: [] }), { status: 200 });
require(process.argv[2]);
port.emit("message", { data: { type: "run", task: JSON.parse(process.argv[3]) } });
setTimeout(() => { console.error("Worker did not answer"); process.exit(1); }, 15000);
