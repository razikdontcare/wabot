import {
  createOpenAICompatible,
  type OpenAICompatibleProvider,
} from "@ai-sdk/openai-compatible";
import type { LanguageModel } from "ai";
import {
  AI_MODELS,
  BotConfig,
  normalizeOpenAICompatibleBaseUrl,
  resolveAIModelKey,
  type AIModelId,
  type AIModelKey,
} from "../../infrastructure/config/config.js";

export type AIProviderName = "sumopod";

export interface AIProviderRoute {
  provider: AIProviderName;
  modelKey: AIModelKey;
  modelId: AIModelId;
  supportsMultimodal: boolean;
  model: LanguageModel;
}

export class AIProviderRouterService {
  private static instance: AIProviderRouterService | null = null;

  private sumopodClient: OpenAICompatibleProvider | null = null;
  private cachedApiKey = "";
  private cachedBaseUrl = "";

  static getInstance(): AIProviderRouterService {
    if (!AIProviderRouterService.instance) {
      AIProviderRouterService.instance = new AIProviderRouterService();
    }

    return AIProviderRouterService.instance;
  }

  getRoutedModel(options?: {
    requiresMultimodal?: boolean;
    preferredModel?: AIModelKey | string | null;
  }): AIProviderRoute {
    const apiKey = process.env.SUMOPOD_API_KEY || BotConfig.sumopodApiKey;
    if (!apiKey) {
      throw new Error(
        "No AI provider key configured. Set SUMOPOD_API_KEY.",
      );
    }

    const baseURL = process.env.SUMOPOD_BASE_URL
      ? normalizeOpenAICompatibleBaseUrl(process.env.SUMOPOD_BASE_URL)
      : BotConfig.sumopodBaseUrl;

    const modelKey =
      resolveAIModelKey(options?.preferredModel) ?? BotConfig.aiDefaultModel;
    const modelId = AI_MODELS[modelKey];
    const client = this.getClient(apiKey, baseURL);

    return {
      provider: "sumopod",
      modelKey,
      modelId,
      supportsMultimodal: true,
      model: client.chatModel(modelId),
    };
  }

  private getClient(apiKey: string, baseURL: string): OpenAICompatibleProvider {
    if (
      !this.sumopodClient ||
      this.cachedApiKey !== apiKey ||
      this.cachedBaseUrl !== baseURL
    ) {
      this.sumopodClient = createOpenAICompatible({
        name: "sumopod",
        baseURL,
        apiKey,
      });
      this.cachedApiKey = apiKey;
      this.cachedBaseUrl = baseURL;
    }

    return this.sumopodClient;
  }
}
