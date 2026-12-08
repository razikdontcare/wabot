import { afterEach, describe, expect, it } from "bun:test";
import { AIProviderRouterService } from "../src/domain/services/AIProviderRouterService.js";
import {
  AI_MODEL_KEYS,
  AI_MODELS,
  BotConfig,
  normalizeOpenAICompatibleBaseUrl,
  resolveAIModelKey,
} from "../src/infrastructure/config/config.js";

describe("AIProviderRouterService (Sumopod)", () => {
  const originalKey = process.env.SUMOPOD_API_KEY;
  const originalBaseUrl = process.env.SUMOPOD_BASE_URL;
  const originalConfigKey = BotConfig.sumopodApiKey;

  afterEach(() => {
    if (originalKey === undefined) delete process.env.SUMOPOD_API_KEY;
    else process.env.SUMOPOD_API_KEY = originalKey;

    if (originalBaseUrl === undefined) delete process.env.SUMOPOD_BASE_URL;
    else process.env.SUMOPOD_BASE_URL = originalBaseUrl;

    BotConfig.sumopodApiKey = originalConfigKey;
  });

  it("normalizes OpenAI-compatible base URLs cleanly", () => {
    expect(normalizeOpenAICompatibleBaseUrl(undefined)).toBe(
      "https://ai.sumopod.com/v1",
    );
    expect(normalizeOpenAICompatibleBaseUrl("https://ai.sumopod.com")).toBe(
      "https://ai.sumopod.com/v1",
    );
    expect(normalizeOpenAICompatibleBaseUrl("https://ai.sumopod.com/")).toBe(
      "https://ai.sumopod.com/v1",
    );
    expect(normalizeOpenAICompatibleBaseUrl("https://ai.sumopod.com/v1/")).toBe(
      "https://ai.sumopod.com/v1",
    );
  });

  it("resolves every entry in AI_MODELS by alias, full ID, and case-insensitively", () => {
    for (const key of AI_MODEL_KEYS) {
      const modelId = AI_MODELS[key];
      expect(resolveAIModelKey(key)).toBe(key);
      expect(resolveAIModelKey(key.toUpperCase())).toBe(key);
      expect(resolveAIModelKey(modelId)).toBe(key);
      expect(resolveAIModelKey(modelId.toLowerCase())).toBe(key);
    }
    expect(resolveAIModelKey("unknown-model")).toBeNull();
  });

  it("defaults to glm-5.3-flash on Sumopod with multimodal enabled", () => {
    process.env.SUMOPOD_API_KEY = "sk-test-sumopod";
    const router = AIProviderRouterService.getInstance();

    const route = router.getRoutedModel();
    expect(route.provider).toBe("sumopod");
    expect(route.modelKey).toBe("glm");
    expect(route.modelId).toBe(AI_MODELS.glm);
    expect(route.supportsMultimodal).toBe(true);
  });

  it("routes every configured AI_MODELS key and full ID cleanly", () => {
    process.env.SUMOPOD_API_KEY = "sk-test-sumopod";
    const router = AIProviderRouterService.getInstance();

    for (const key of AI_MODEL_KEYS) {
      const expectedId = AI_MODELS[key];
      const byAlias = router.getRoutedModel({
        preferredModel: key,
        requiresMultimodal: true,
      });
      expect(byAlias.provider).toBe("sumopod");
      expect(byAlias.modelKey).toBe(key);
      expect(byAlias.modelId).toBe(expectedId);
      expect(byAlias.supportsMultimodal).toBe(true);

      const byFullId = router.getRoutedModel({
        preferredModel: expectedId,
      });
      expect(byFullId.modelKey).toBe(key);
      expect(byFullId.modelId).toBe(expectedId);
    }
  });

  it("falls back to default model for invalid preference and throws when SUMOPOD_API_KEY is missing", () => {
    process.env.SUMOPOD_API_KEY = "sk-test-sumopod";
    const router = AIProviderRouterService.getInstance();

    expect(router.getRoutedModel({ preferredModel: "google" }).modelId).toBe(
      "glm-5.3-flash",
    );

    delete process.env.SUMOPOD_API_KEY;
    BotConfig.sumopodApiKey = "";
    expect(() => router.getRoutedModel()).toThrow("SUMOPOD_API_KEY");
  });
});
