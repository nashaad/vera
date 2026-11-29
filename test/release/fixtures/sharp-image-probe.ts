import { strict as assert } from "node:assert";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

interface ImageTool {
    run(input: {
        input: { path: string };
        workspace: string;
        signal: AbortSignal;
    }): Promise<{ output: string; imagePaths: string[] }>;
}

interface SmokeModules {
    ImageAttachmentService: typeof import("../../../src/attachments/service.ts").ImageAttachmentService;
    IMAGE_ATTACHMENT_LIMITS: typeof import("../../../src/attachments/image.ts").IMAGE_ATTACHMENT_LIMITS;
    SessionStore: typeof import("../../../src/store/session-store.ts").SessionStore;
    saveFeedback: typeof import("../../../src/feedback/store.ts").saveFeedback;
}

export async function runImageSmoke(modules: SmokeModules): Promise<void> {
    const releaseRoot = process.env.VERA_IMAGE_SMOKE_RELEASE;
    const home = process.env.VERA_HOME;
    if (releaseRoot === undefined || home === undefined) {
        throw new Error("Image smoke requires a release root and Vera home");
    }
    const extensionUrl = pathToFileURL(join(releaseRoot, "src", "core-extensions", "view-image", "extension.ts")).href;
    const png = Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEklEQVQImWP4z8AAQVDqPwMDAEHSBfsYFwTiAAAAAElFTkSuQmCC",
        "base64",
    );
    const imagePath = join(home, "crow.png");
    await writeFile(imagePath, png);

    const extension = await import(extensionUrl);
    const tools: ImageTool[] = [];
    extension.activate({ tools: { register(tool: ImageTool) { tools.push(tool); } } });
    assert.equal(tools.length, 1);
    const result = await tools[0]!.run({
        input: { path: imagePath },
        workspace: home,
        signal: new AbortController().signal,
    });
    assert.equal(result.output, `crow.png: PNG, 3x2, ${png.byteLength} bytes`);
    assert.deepEqual(result.imagePaths, [await realpath(imagePath)]);

    const { ImageAttachmentService, IMAGE_ATTACHMENT_LIMITS, SessionStore, saveFeedback } = modules;
    const sessionPath = join(home, "crow.jsonl");
    const session = await SessionStore.create(sessionPath, { sessionId: "crow", cwd: home });
    const service = new ImageAttachmentService(session, IMAGE_ATTACHMENT_LIMITS);
    const attachment = await service.attachFile(imagePath);
    assert.equal(attachment.width, 3);
    assert.equal(attachment.height, 2);
    const reopened = await SessionStore.open(sessionPath);
    const content = await new ImageAttachmentService(reopened, IMAGE_ATTACHMENT_LIMITS).readContent(attachment.id);
    assert.deepEqual(Buffer.from(content.data), png);

    const feedback = await saveFeedback(home, {
        kind: "bug",
        title: "Crow's map",
        description: "The crow found a cove.",
        source: "chat",
        imagePaths: [imagePath],
    });
    assert.deepEqual(await readFile(join(feedback, "image-1.png")), png);
    console.log("view_image, attachment, and feedback: PNG 3x2");
}
