import type { WebSocketInfo } from "../types/types.js";

export async function sendSoundSticker(
  sock: WebSocketInfo,
  jid: string,
  sticker: Buffer,
  audio: Buffer,
): Promise<void> {
  await sock.sendMessage(jid, {
    sticker,
    sound: audio,
    isAnimated: true,
  });
}
