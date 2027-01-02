import { Collection, MongoClient } from "mongodb";
import {
  BotConfig,
  resolveAIModelKey,
  type AIModelKey,
} from "../../infrastructure/config/config.js";
import {
  resolveAIPersonality,
  type AIPersonality,
} from "../../shared/utils/promptLoader.js";
import { getActiveMongoClient } from "../../infrastructure/config/mongo.js";

export const PRIVATE_WHATSAPP_JID = /@(s\.whatsapp\.net|lid)$/;
const HOUR_MS = 3_600_000;
const FOLLOW_UP_EXPIRY_MS = 12 * HOUR_MS;

export type NexaFollowUp = {
  dueAt: Date;
  retryAt?: Date;
  claimedAt?: Date;
} & (
  | { text: string; reunion?: never }
  | {
      reunion: "calmed" | "apology";
      history?: { role: "user" | "assistant"; content: string }[];
      apology?: string;
    }
);

export interface UserPreference {
  user: string; // WhatsApp JID
  language?: string;
  nickname?: string;
  notifications?: boolean;
  customAliases?: Record<string, string>;
  aiModelPreference?: AIModelKey;
  aiPersonalityPreference?: AIPersonality;
  nexaIgnoreUntil?: Date;
  nexaFollowUp?: NexaFollowUp;
  nexaLastSentAt?: Date;
  stickerAuthor?: string;
  stickerPack?: string;
  traits?: Record<string, string>; // User profile traits graph
}

export class UserPreferenceService {
  private dbName: string;
  private collectionName: string;

  private get collection(): Collection<UserPreference> {
    return getActiveMongoClient().db(this.dbName).collection<UserPreference>(this.collectionName);
  }

  constructor(
    _mongoClient: MongoClient,
    dbName = BotConfig.sessionName,
    collectionName = "user_preferences",
  ) {
    this.dbName = dbName;
    this.collectionName = collectionName;
  }

  async get(user: string): Promise<UserPreference | null> {
    return this.collection.findOne({ user });
  }

  async set(user: string, data: Partial<UserPreference>): Promise<void> {
    await this.collection.updateOne({ user }, { $set: data }, { upsert: true });
  }

  async cancelNexaFollowUp(user: string): Promise<void> {
    await this.collection.updateOne({ user }, { $unset: { nexaFollowUp: "" } });
  }

  async queueNexaFollowUp(user: string, text: string, hours: number): Promise<void> {
    const dueAt = new Date(Date.now() + hours * HOUR_MS);
    await this.set(user, { nexaFollowUp: { text, dueAt } });
  }

  async discardExpiredNexaFollowUps(now: Date): Promise<void> {
    await this.collection.updateMany(
      { "nexaFollowUp.dueAt": { $lte: new Date(now.getTime() - FOLLOW_UP_EXPIRY_MS) } },
      { $unset: { nexaFollowUp: "" } },
    );
  }

  async claimNexaFollowUp(now: Date): Promise<UserPreference | null> {
    // Keep the draft cancellable while the model writes the greeting.
    return this.collection.findOneAndUpdate(
      {
        user: PRIVATE_WHATSAPP_JID,
        $or: [
          { aiPersonalityPreference: { $exists: false } },
          { aiPersonalityPreference: "nexa" },
        ],
        nexaIgnoreUntil: { $not: { $gt: now } },
        nexaLastSentAt: { $not: { $gt: new Date(now.getTime() - 24 * HOUR_MS) } },
        "nexaFollowUp.retryAt": { $not: { $gt: now } },
        "nexaFollowUp.claimedAt": { $not: { $gt: new Date(now.getTime() - 15 * 60_000) } },
        "nexaFollowUp.dueAt": {
          $lte: now,
          $gt: new Date(now.getTime() - FOLLOW_UP_EXPIRY_MS),
        },
      },
      { $set: { "nexaFollowUp.claimedAt": now } },
      { sort: { "nexaFollowUp.dueAt": 1 }, returnDocument: "before" },
    );
  }

  async consumeNexaFollowUp(user: string, claimedAt: Date): Promise<boolean> {
    const result = await this.collection.updateOne(
      {
        user,
        "nexaFollowUp.claimedAt": claimedAt,
        $or: [
          { aiPersonalityPreference: { $exists: false } },
          { aiPersonalityPreference: "nexa" },
        ],
        nexaIgnoreUntil: { $not: { $gt: new Date() } },
      },
      { $unset: { nexaFollowUp: "" }, $set: { nexaLastSentAt: claimedAt } },
    );
    return result.modifiedCount === 1;
  }

  async retryNexaFollowUp(previous: UserPreference, claimedAt: Date): Promise<void> {
    if (!previous.nexaFollowUp || previous.nexaFollowUp.retryAt) return;
    await this.collection.updateOne(
      {
        user: previous.user,
        nexaLastSentAt: claimedAt,
        nexaFollowUp: { $exists: false },
      },
      {
        $set: {
          nexaFollowUp: {
            ...previous.nexaFollowUp,
            retryAt: new Date(claimedAt.getTime() + 15 * 60_000),
          },
        },
        $unset: { nexaLastSentAt: "" },
      },
    );
  }

  async noteNexaApology(user: string, until: Date, message: string): Promise<void> {
    await this.collection.updateOne(
      { user, nexaIgnoreUntil: until, "nexaFollowUp.reunion": { $exists: true } },
      {
        $set: {
          "nexaFollowUp.reunion": "apology",
          "nexaFollowUp.apology": message.slice(0, 800),
        },
        $unset: { "nexaFollowUp.claimedAt": "", "nexaFollowUp.text": "" },
      },
    );
  }

  async clearNexaBreak(user: string, until: Date): Promise<void> {
    // A late reply must not cancel a newer break started in another chat.
    await this.collection.updateOne(
      { user, nexaIgnoreUntil: until },
      { $unset: { nexaIgnoreUntil: "", nexaFollowUp: "" } },
    );
  }

  async getProfileGraph(user: string): Promise<Record<string, string>> {
    const preference = await this.get(user);
    return preference?.traits || {};
  }

  async updateProfileTrait(
    user: string,
    key: string,
    value: string,
  ): Promise<void> {
    const field = `traits.${key}`;
    await this.collection.updateOne(
      { user },
      { $set: { [field]: value } },
      { upsert: true },
    );
  }

  async deleteProfileTrait(user: string, key: string): Promise<void> {
    const field = `traits.${key}`;
    await this.collection.updateOne(
      { user },
      { $unset: { [field]: "" } },
    );
  }

  async getAIModelPreference(user: string): Promise<AIModelKey | null> {
    const preference = await this.get(user);
    return resolveAIModelKey(preference?.aiModelPreference);
  }

  async setAIModelPreference(
    user: string,
    model: AIModelKey,
  ): Promise<void> {
    await this.set(user, { aiModelPreference: model });
  }

  async clearAIModelPreference(user: string): Promise<void> {
    await this.collection.updateOne(
      { user },
      { $unset: { aiModelPreference: "", aiProviderPreference: "" } },
    );
  }

  async getAIPersonalityPreference(
    user: string,
  ): Promise<AIPersonality | null> {
    const preference = await this.get(user);
    const storedPreference = preference?.aiPersonalityPreference || null;
    const resolvedPreference = resolveAIPersonality(storedPreference);

    if (storedPreference && !resolvedPreference) {
      await this.clearAIPersonalityPreference(user);
      return null;
    }

    return resolvedPreference;
  }

  async setAIPersonalityPreference(
    user: string,
    personality: AIPersonality,
  ): Promise<void> {
    await this.set(user, { aiPersonalityPreference: personality });
  }

  async clearAIPersonalityPreference(user: string): Promise<void> {
    await this.collection.updateOne(
      { user },
      { $unset: { aiPersonalityPreference: "" } },
    );
  }
}
