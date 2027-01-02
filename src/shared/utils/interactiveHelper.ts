import {
  getInteractiveResponse,
  normalizeMessageContent,
  type AnyMessageContent,
  type FormAnswers,
  type FormOptions,
  type ListSection,
  type MiscMessageGenerationOptions,
  type NativeFlowButton,
  type proto,
  type WAMediaUpload,
  type WAMessage,
} from "baileys";
import { log } from "../../infrastructure/config/config.js";
import type { WebSocketInfo } from "../types/types.js";

export const MAX_REPLY_BUTTONS = 3;
export const MAX_BUTTON_LABEL_LENGTH = 20;
export const MAX_LIST_SECTIONS = 10;
export const MAX_LIST_ROWS_PER_SECTION = 10;
export const MAX_LIST_TITLE_LENGTH = 60;
export const MAX_LIST_ROW_TITLE_LENGTH = 24;
export const MAX_LIST_ROW_DESC_LENGTH = 72;
export const MAX_LIST_BUTTON_LENGTH = 20;

export type NormalizedInteractiveTap =
  | {
      kind: "button";
      id: string;
      title: string;
      quotedId?: string;
      quotedParticipant?: string;
      quotedRemoteJid?: string;
    }
  | {
      kind: "list";
      id: string;
      title: string;
      description?: string;
      quotedId?: string;
      quotedParticipant?: string;
      quotedRemoteJid?: string;
    }
  | {
      kind: "form";
      name: string;
      answers: FormAnswers;
      quotedId?: string;
      quotedParticipant?: string;
      quotedRemoteJid?: string;
      rawText?: string;
    };

export interface ReplyButtonInput {
  id: string;
  text: string;
}

export interface SendReplyButtonsOptions {
  body: string;
  footer?: string;
  title?: string;
  image?: WAMediaUpload;
  buttons: ReplyButtonInput[];
  mentions?: string[];
  fallbackText?: string;
  quoted?: WAMessage;
}

export interface SendListMessageOptions {
  title?: string;
  body: string;
  footer?: string;
  buttonText: string;
  sections: Array<{
    title?: string;
    rows: Array<{
      id: string;
      title: string;
      description?: string;
    }>;
  }>;
  mentions?: string[];
  fallbackText?: string;
  quoted?: WAMessage;
}

export interface SendInteractiveFormOptions {
  body: string;
  footer?: string;
  title?: string;
  form: FormOptions;
  fallbackText?: string;
  quoted?: WAMessage;
}

export interface SendOfferCardOptions {
  body: string;
  footer?: string;
  offerTitle: string;
  copyCode?: string;
  copyText?: string;
  url?: string;
  urlText?: string;
  /** Expiration timestamp in Unix milliseconds or Date. Ignored if in the past. */
  expiresAt?: number | Date | null;
  fallbackText?: string;
  quoted?: WAMessage;
}

export function truncateLabel(text: string, maxLength: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

const FORM_METADATA_KEYS = new Set([
  "__proto__",
  "response",
  "flow_token",
  "version",
  "payload",
]);

const FORM_LABEL_TO_ID: Record<string, string> = {
  "url (http/https)": "url",
  "pilih format": "mode",
  "opsi tiktok (opsional)": "extra",
  "pilih kurir": "courier",
  "masukkan nomor resi (tanpa spasi)": "resi",
  "nomor resi": "resi",
  "dari mata uang": "from",
  "ke mata uang": "to",
  "jumlah (contoh: 50, 100k, 2jt)": "amount",
  nominal: "amount",
  "mode permainan": "mode",
  "pilih class karakter": "archetype",
  "nama pahlawan": "hero_name",
  "kapan harus diingatkan?": "time_preset",
  "mode pengiriman": "delivery",
  "pesan reminder": "message",
  "waktu kustom (jika pilih 'tulis waktu sendiri')": "custom_time",
  "pilih kota": "city",
  "apa yang ingin dilihat?": "view",
  tanggal: "date",
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function collectStringAnswers(
  source: Record<string, unknown>,
  skipMetadata = true,
): FormAnswers {
  const answers: FormAnswers = {};
  for (const [key, value] of Object.entries(source)) {
    if (skipMetadata && FORM_METADATA_KEYS.has(key)) continue;
    if (typeof value === "string") {
      answers[key] = value;
    } else if (
      Array.isArray(value) &&
      value.every((item) => typeof item === "string")
    ) {
      answers[key] = value;
    }
  }
  return answers;
}

function parseFormattedFormBodyText(text: string): FormAnswers {
  const answers: FormAnswers = {};
  const blocks = text.split(/\r?\n\s*\r?\n/);
  for (const block of blocks) {
    const lines = block
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length < 2) continue;
    const labelKey = lines[0].toLowerCase().replace(/\s+/g, " ");
    const fieldId = FORM_LABEL_TO_ID[labelKey];
    if (!fieldId) continue;
    answers[fieldId] = lines.slice(1).join(" ").trim();
  }
  return answers;
}

function extractFormAnswers(
  response: Extract<NonNullable<ReturnType<typeof getInteractiveResponse>>, { type: "native_flow" }>,
): FormAnswers | null {
  if (response.answers && Object.keys(response.answers).length > 0) {
    return response.answers;
  }

  const looksLikeForm = response.name === "form_message";
  if (isPlainObject(response.params)) {
    let candidate: Record<string, unknown> = response.params;
    const nested = candidate.response;
    if (typeof nested === "string") {
      try {
        const parsed = JSON.parse(nested);
        if (isPlainObject(parsed)) {
          candidate = parsed;
        }
      } catch {
        // Not JSON; fall through to top-level params
      }
    } else if (isPlainObject(nested)) {
      candidate = nested;
    }

    const extracted = collectStringAnswers(candidate, true);
    if (
      Object.keys(extracted).length > 0 &&
      (looksLikeForm || !("id" in response.params))
    ) {
      return extracted;
    }
  }

  if (looksLikeForm && response.text?.trim()) {
    const fromBody = parseFormattedFormBodyText(response.text);
    if (Object.keys(fromBody).length > 0) {
      return fromBody;
    }
  }

  return null;
}

function extractQuotedRemoteJid(
  message: WAMessage | proto.IWebMessageInfo | proto.IMessage,
): string | undefined {
  const raw =
    "key" in message || "message" in message
      ? (message as WAMessage | proto.IWebMessageInfo).message
      : (message as proto.IMessage);
  const content = normalizeMessageContent(raw);
  if (!content) return undefined;
  const ctx =
    content.buttonsResponseMessage?.contextInfo ??
    content.templateButtonReplyMessage?.contextInfo ??
    content.listResponseMessage?.contextInfo ??
    content.interactiveResponseMessage?.contextInfo;
  return ctx?.remoteJid ?? undefined;
}

export function normalizeInteractiveTap(
  message: WAMessage | proto.IWebMessageInfo | proto.IMessage | null | undefined,
): NormalizedInteractiveTap | null {
  if (!message) return null;
  const response = getInteractiveResponse(message);
  if (!response) return null;
  const quotedRemoteJid = extractQuotedRemoteJid(message);

  if (response.type === "buttons" || response.type === "template") {
    if (!response.id) return null;
    return {
      kind: "button",
      id: response.id,
      title: response.text,
      quotedId: response.quotedId,
      quotedParticipant: response.quotedParticipant,
      quotedRemoteJid,
    };
  }

  if (response.type === "list") {
    if (!response.id) return null;
    return {
      kind: "list",
      id: response.id,
      title: response.title,
      description: response.description,
      quotedId: response.quotedId,
      quotedParticipant: response.quotedParticipant,
      quotedRemoteJid,
    };
  }

  if (response.type === "native_flow") {
    const answers = extractFormAnswers(response);
    if (answers && Object.keys(answers).length > 0) {
      return {
        kind: "form",
        name: response.name,
        answers,
        quotedId: response.quotedId,
        quotedParticipant: response.quotedParticipant,
        quotedRemoteJid,
        ...(response.text?.trim() ? { rawText: response.text } : {}),
      };
    }
    if (response.name === "form_message") {
      log.debug("Unparseable form_message interactiveResponseMessage", {
        paramsJson: response.paramsJson,
        text: response.text,
      });
    }
    if (response.id) {
      return {
        kind: "list",
        id: response.id,
        title: response.text,
        quotedId: response.quotedId,
        quotedParticipant: response.quotedParticipant,
        quotedRemoteJid,
      };
    }
  }

  return null;
}

async function sendWithTextFallback(
  sock: WebSocketInfo,
  jid: string,
  payload: AnyMessageContent,
  fallbackText: string,
  quoted?: WAMessage,
  mentions?: string[],
  fallbackImage?: WAMediaUpload,
): Promise<WAMessage | undefined> {
  const options: MiscMessageGenerationOptions | undefined = quoted
    ? { quoted }
    : undefined;
  try {
    return await sock.sendMessage(jid, payload, options);
  } catch (error) {
    log.warn(
      `Interactive message send failed in ${jid}; falling back to ${fallbackImage ? "image+caption" : "plain text"}:`,
      error instanceof Error ? error.message : String(error),
    );
    const fallbackContent: AnyMessageContent = fallbackImage
      ? {
          image: fallbackImage,
          caption: fallbackText,
          ...(mentions && mentions.length > 0 ? { mentions } : {}),
        }
      : {
          text: fallbackText,
          ...(mentions && mentions.length > 0 ? { mentions } : {}),
        };
    return sock.sendMessage(jid, fallbackContent, options);
  }
}

export async function sendReplyButtons(
  sock: WebSocketInfo,
  jid: string,
  options: SendReplyButtonsOptions,
): Promise<WAMessage | undefined> {
  const fallback = options.fallbackText ?? options.body;
  const safeButtons = options.buttons
    .filter((btn) => btn.id.trim().length > 0 && btn.text.trim().length > 0)
    .slice(0, MAX_REPLY_BUTTONS)
    .map((btn) => ({
      id: btn.id.trim(),
      text: truncateLabel(btn.text, MAX_BUTTON_LABEL_LENGTH),
    }));

  if (safeButtons.length === 0) {
    const content: AnyMessageContent = options.image
      ? {
          image: options.image,
          caption: fallback,
          ...(options.mentions && options.mentions.length > 0
            ? { mentions: options.mentions }
            : {}),
        }
      : {
          text: fallback,
          ...(options.mentions && options.mentions.length > 0
            ? { mentions: options.mentions }
            : {}),
        };
    return sock.sendMessage(
      jid,
      content,
      options.quoted ? { quoted: options.quoted } : undefined,
    );
  }

  const header = options.image
    ? { image: options.image }
    : options.title
      ? { title: options.title }
      : undefined;

  const payload: AnyMessageContent = {
    replyButtons: {
      body: options.body,
      ...(options.footer ? { footer: options.footer } : {}),
      ...(header ? { header } : {}),
      buttons: safeButtons,
    },
    ...(options.mentions && options.mentions.length > 0
      ? { mentions: options.mentions }
      : {}),
  };

  return sendWithTextFallback(
    sock,
    jid,
    payload,
    fallback,
    options.quoted,
    options.mentions,
    options.image,
  );
}

export async function sendListMessage(
  sock: WebSocketInfo,
  jid: string,
  options: SendListMessageOptions,
): Promise<WAMessage | undefined> {
  const fallback = options.fallbackText ?? options.body;

  const safeSections: ListSection[] = options.sections
    .filter((section) => Array.isArray(section.rows) && section.rows.length > 0)
    .slice(0, MAX_LIST_SECTIONS)
    .map((section) => ({
      ...(section.title
        ? { title: truncateLabel(section.title, MAX_LIST_ROW_TITLE_LENGTH) }
        : {}),
      rows: section.rows
        .filter((row) => row.id.trim().length > 0 && row.title.trim().length > 0)
        .slice(0, MAX_LIST_ROWS_PER_SECTION)
        .map((row) => ({
          id: row.id.trim(),
          title: truncateLabel(row.title, MAX_LIST_ROW_TITLE_LENGTH),
          ...(row.description
            ? {
                description: truncateLabel(
                  row.description,
                  MAX_LIST_ROW_DESC_LENGTH,
                ),
              }
            : {}),
        })),
    }))
    .filter((section) => section.rows.length > 0);

  if (safeSections.length === 0) {
    return sock.sendMessage(
      jid,
      {
        text: fallback,
        ...(options.mentions && options.mentions.length > 0
          ? { mentions: options.mentions }
          : {}),
      },
      options.quoted ? { quoted: options.quoted } : undefined,
    );
  }

  const payload: AnyMessageContent = {
    list: {
      body: options.body,
      buttonText: truncateLabel(options.buttonText, MAX_LIST_BUTTON_LENGTH),
      sections: safeSections,
      ...(options.title
        ? { title: truncateLabel(options.title, MAX_LIST_TITLE_LENGTH) }
        : {}),
      ...(options.footer ? { footer: options.footer } : {}),
    },
    ...(options.mentions && options.mentions.length > 0
      ? { mentions: options.mentions }
      : {}),
  };

  return sendWithTextFallback(
    sock,
    jid,
    payload,
    fallback,
    options.quoted,
    options.mentions,
  );
}

export async function sendInteractiveForm(
  sock: WebSocketInfo,
  jid: string,
  options: SendInteractiveFormOptions,
): Promise<WAMessage | undefined> {
  const fallback = options.fallbackText ?? options.body;
  const payload: AnyMessageContent = {
    interactive: {
      body: options.body,
      ...(options.footer ? { footer: options.footer } : {}),
      ...(options.title ? { header: { title: options.title } } : {}),
      form: options.form,
    },
  };

  return sendWithTextFallback(sock, jid, payload, fallback, options.quoted);
}

export async function sendOfferCard(
  sock: WebSocketInfo,
  jid: string,
  options: SendOfferCardOptions,
): Promise<WAMessage | undefined> {
  const fallback = options.fallbackText ?? options.body;
  const copyCode = options.copyCode?.trim() || undefined;
  const validUrl =
    options.url?.trim() && /^https?:\/\//i.test(options.url.trim())
      ? options.url.trim()
      : undefined;

  if (!copyCode && !validUrl) {
    return sock.sendMessage(
      jid,
      { text: fallback },
      options.quoted ? { quoted: options.quoted } : undefined,
    );
  }

  // Do NOT push cta_copy into buttons when limitedTimeOffer is set.
  // In Baileys 7.4.0, mixing both causes patchInteractiveMessageForDevice to wrap
  // the message in documentWithCaptionMessage on primary Android devices (device === 0),
  // which consumer Android hides in 1:1 chats. Baileys automatically injects cta_copy
  // for linked Web devices via toLinkedDeviceOfferMessage.
  const buttons: NativeFlowButton[] = [];
  if (validUrl) {
    buttons.push({
      type: "cta_url",
      text: truncateLabel(options.urlText || "Buka Promo", MAX_BUTTON_LABEL_LENGTH),
      url: validUrl,
    });
  }

  let expirationTime: number | undefined;
  if (options.expiresAt !== undefined && options.expiresAt !== null) {
    const ms =
      options.expiresAt instanceof Date
        ? options.expiresAt.getTime()
        : options.expiresAt;
    if (Number.isFinite(ms) && ms > Date.now()) {
      expirationTime = Math.floor(ms);
    }
  }

  const payload: AnyMessageContent = {
    interactive: {
      body: options.body,
      ...(options.footer ? { footer: options.footer } : {}),
      nativeFlow: {
        buttons,
        copyButtonFormat: "auto",
        limitedTimeOffer: {
          text: truncateLabel(options.offerTitle, 60),
          ...(copyCode ? { copyCode } : {}),
          ...(validUrl ? { url: validUrl } : {}),
          ...(expirationTime ? { expirationTime } : {}),
        },
      },
    },
  };

  return sendWithTextFallback(sock, jid, payload, fallback, options.quoted);
}
