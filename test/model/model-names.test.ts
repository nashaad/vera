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
        ["xiaomi/mimo-v2.5-flash", "Xiaomi MiMo V2.5 Flash"],
        ["minimax/minimax-m4", "MiniMax M4"],
        ["minimax/minimax-m3.5", "MiniMax M3.5"],
        ["deepseek/deepseek-v4.2", "DeepSeek V4.2"],
        ["moonshotai/kimi-k3.1", "Moonshot AI Kimi K3.1"],
        ["qwen/qwen3.6-35b-a3b", "Qwen3.6 35B A3B"],
        ["claude-sonnet-4-1", "Claude Sonnet 4.1"],
        ["anthropic/claude-sonnet-4-1", "Anthropic Claude Sonnet 4.1"],
        ["openai/gpt-5.6-sol", "OpenAI GPT 5.6 Sol"],
        ["gemini-2-5-pro", "Gemini 2.5 Pro"],
        ["kimi-k2-0905", "Kimi K2 0905"],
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
        expect(brandName("openai")).toBe("OpenAI");
        expect(brandName("gpt")).toBe("GPT");
        expect(brandName("anthropic")).toBe("Anthropic");
        expect(brandName("claude")).toBe("Claude");
        expect(brandName("google")).toBe("Google");
        expect(brandName("gemini")).toBe("Gemini");
        expect(brandName("meta")).toBe("Meta");
        expect(brandName("llama")).toBe("Llama");
        expect(brandName("mistral")).toBe("Mistral");
        expect(brandName("xai")).toBe("xAI");
        expect(brandName("acme")).toBeUndefined();
    });
});
