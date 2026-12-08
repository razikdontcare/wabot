import NodeCache from "node-cache";

// Tracks WhatsApp message IDs sent by AskAICommand so direct replies to those
// bubbles continue the AI conversation without triggering on unrelated bot
// replies (e.g. !tix, !sticker, !rpg, !help).
const AI_MESSAGE_TTL_SECONDS = 24 * 60 * 60;
const aiMessageIds = new NodeCache({
  stdTTL: AI_MESSAGE_TTL_SECONDS,
  checkperiod: 600,
  useClones: false,
  maxKeys: 5000,
});

export function trackAIMessageId(messageId?: string | null): void {
  const id = messageId?.trim();
  if (!id) return;
  try {
    aiMessageIds.set(id, true);
  } catch {
    // If maxKeys is ever hit, evict oldest entries cleanly by flushing expired keys.
    aiMessageIds.flushAll();
    aiMessageIds.set(id, true);
  }
}

export function isTrackedAIMessageId(messageId?: string | null): boolean {
  const id = messageId?.trim();
  if (!id) return false;
  return Boolean(aiMessageIds.get<boolean>(id));
}

export function clearTrackedAIMessagesForTests(): void {
  aiMessageIds.flushAll();
}
