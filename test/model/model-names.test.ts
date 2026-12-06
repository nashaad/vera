import { describe, expect, test } from "bun:test";

import { brandName, modelNameFromId } from "../../src/model/model-names.ts";

describe("model names from ids", () => {
    test.each([
        ["mimo-v2.5-pro", "MiMo V2.5 Pro"],
        ["deepseek-v3.2", "DeepSeek V3.2"],
        ["minimax-m2", "MiniMax M2"],
        ["qwen3.6-35b-a3b", "Qwen3.6 35B A3B"],
        ["glm-4.6", "GLM 4.6"],
        ["kimi-k2", "Kimi K2"],
        ["xiaomi/mimo-v2.5-pro", "Xiaomi MiMo V2.5 Pro"],
    ])("%s becomes %s", (id, name) => {
        expect(modelNameFromId(id)).toBe(name);
    });

    test("@core known brands keep their own casing and are never title-cased", () => {
        expect(brandName("xiaomi")).toBe("Xiaomi");
        expect(brandName("mimo")).toBe("MiMo");
        expect(brandName("minimax")).toBe("MiniMax");
        expect(brandName("MoonshotAI")).toBe("Moonshot AI");
        expect(brandName("z.ai")).toBe("Z.ai");
        expect(brandName("deepseek")).toBe("DeepSeek");
        expect(brandName("openrouter")).toBe("OpenRouter");
        expect(brandName("qwen")).toBe("Qwen");
        expect(brandName("glm")).toBe("GLM");
        expect(brandName("kimi")).toBe("Kimi");
        expect(brandName("acme")).toBeUndefined();
    });
});
