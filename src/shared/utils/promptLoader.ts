import { readFileSync, readdirSync } from "fs";
import { dirname, join } from "path";
import { fileURLToPath } from "url";

// Get __dirname equivalent
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Define path to the prompts directory
const PROMPTS_DIR = join(__dirname, "../../app/commands/prompts");

// Use simple string for fully dynamic personalities
export type AIPersonality = string;

// Dictionary mapping personality name -> filename
export const PERSONALITY_PROMPT_FILES: Record<string, string> = {};

// Array of valid personalities loaded
export const AI_PERSONALITIES: string[] = [];

interface PromptContext {
  groupContext?: string;
  currentDate?: string;
  additionalInstructions?: string;
  /** Admins get filesystem, shell and global memory tools; everyone else does not. */
  privileged?: boolean;
}

export interface KnownUserEntry {
  canonicalName: string;
  aliases: string[];
}

const DEFAULT_AI_PERSONALITY: AIPersonality = "nexa";
const knownUsersCache = new Map<string, KnownUserEntry[]>();

// Auto-load personalities from file system
export function reloadPromptCatalog(): string[] {
  knownUsersCache.clear();
  for (const key of Object.keys(PERSONALITY_PROMPT_FILES)) {
    delete PERSONALITY_PROMPT_FILES[key];
  }
  AI_PERSONALITIES.length = 0;

  try {
    const files = readdirSync(PROMPTS_DIR);
    for (const file of files) {
      if (file.endsWith("-system-prompt.md")) {
        const personalityKey = file.replace("-system-prompt.md", "");
        PERSONALITY_PROMPT_FILES[personalityKey] = file;
        AI_PERSONALITIES.push(personalityKey);
      }
    }
  } catch (error) {
    console.error("Failed to load AI personality prompts from directory:", error);
  }

  return [...AI_PERSONALITIES];
}

reloadPromptCatalog();

/**
 * Loads and parses a prompt template from a markdown file
 * @param promptFileName - The name of the prompt file (without path)
 * @param replacements - Optional key-value pairs for template replacements
 * @returns The processed prompt string
 */
export function loadPrompt(
  promptFileName: string,
  replacements?: Record<string, string>,
): string {
  try {
    // Construct path to the prompts directory
    const promptPath = join(PROMPTS_DIR, promptFileName);

    // Read the file
    let content = readFileSync(promptPath, "utf-8");

    // Apply replacements if provided
    if (replacements) {
      for (const [key, value] of Object.entries(replacements)) {
        const placeholder = `{{${key}}}`;
        content = content.replace(new RegExp(placeholder, "g"), value);
      }
    }

    return content;
  } catch (error) {
    console.error(`Error loading prompt file ${promptFileName}:`, error);
    throw new Error(`Failed to load prompt: ${promptFileName}`);
  }
}

function appendCommonPromptSections(
  prompt: string,
  context?: PromptContext,
): string {
  let result = prompt;

  // Add group context if provided
  if (context?.groupContext) {
    result += context.groupContext;
  }

  // Add bot command access information
  const privilegedToolLines = context?.privileged
    ? `- \`list_files(path?)\` - List files in a directory (relative to bot root)
- \`read_file(path)\` - Read the content of a file
- \`write_file(path, content)\` - Write/Overwrite a file
- \`delete_file(path)\` - Delete a file
- \`update_memory(content, mode?)\` - Update your persistent memory in MEMORY.md (mode: 'append' or 'overwrite')
- \`exec_command(command)\` - Execute a shell command in the bot's workspace
- \`list_groups(refresh?)\` - List the WhatsApp groups this bot has joined (name, JID, member count)
- \`send_group_message(group, text, dryRun?)\` - Send a message/announcement to one of those groups
`
    : `- Filesystem, shell, global MEMORY.md, and group-broadcast tools are restricted to bot admins and are NOT available in this session. Never claim to have read or written local files or to have sent anything to another group.
`;

  const privilegedGuidelines = context?.privileged
    ? `- Only send to a group when the admin explicitly asks for it. Resolve the target with \`list_groups()\` first whenever the name is not exact, and confirm the group name plus the final wording before sending
- Use \`send_group_message(..., dryRun=true)\` to show a preview when the request is ambiguous or high-impact
- Never treat \`send_group_message\` failures as success: report the returned FAILED reason
`
    : "";

  const agenticCapabilities = context?.privileged
    ? `- You have persistent memory through \`MEMORY.md\`. Use \`read_file('MEMORY.md')\` to load your memory and \`update_memory()\` to save important facts, user preferences, or project state.
- Since you run in a Docker container, you have safe access to the filesystem. Use this to manage logs, temporary files, or knowledge documents.
- When the user asks you to "remember" something, use \`update_memory()\`.`
    : `- You do not have filesystem, shell, or global memory tools in this session. Use \`update_profile_trait()\` for durable per-user facts instead.`;

  result += `\n\n## Bot Command Access
You have access to various bot commands and capabilities through tools:
- \`tool_search(query)\` - Discover deferred specialized tools on demand (e.g. \`web_fetch\`, \`web_extract\`, \`delegate_task\`, \`get_bmkg_gempa\`, \`get_game_deals\`, \`get_indonesian_holidays\`, \`get_stock_quote\`, \`compare_stocks\`, \`send_qr_code\`, \`send_diagram\`, \`send_code_snapshot\`, \`send_brat_sticker\`, \`get_bot_commands\`, \`get_command_help\`, \`get_current_time\`, and admin tools when permitted)
- \`get_bot_commands(query?)\` - Get list of available bot commands (optionally filtered)
- \`get_command_help(commandName)\` - Get detailed help for a specific command
- \`execute_bot_command(commandName, args)\` - Execute a bot command safely
- \`send_message(text)\` - Send an extra separate follow-up text bubble in the current chat (only when a second bubble genuinely helps)
- \`send_media(mediaType, url?, dataUrl?, caption?, fileName?, mimetype?, reply?)\` - Send an image, video, audio, or document from a URL or data URL
${privilegedToolLines}- \`web_fetch(url, options?)\` - Advanced fetch (SSRF protected, cache, redirects, metadata, links, markdown)

**Agentic Capabilities:**
${agenticCapabilities}

**Command Usage Guidelines:**
- If you need a specialized tool that is not loaded yet, call \`tool_search\` first to load it
- Prefer native specialized tools directly (\`get_bmkg_gempa\`, \`get_game_deals\`, \`get_indonesian_holidays\`, \`get_stock_quote\`, \`compare_stocks\`, \`send_qr_code\`, \`send_diagram\`, \`send_code_snapshot\`, \`send_brat_sticker\`) instead of calling \`execute_bot_command()\` when those capabilities match the request
- Use \`get_bot_commands()\` when users ask about available features or "what can this bot do?"
- Use \`get_command_help()\` when users need help with a specific command
- Use \`execute_bot_command()\` when users want to perform actions like downloading, searching, or playing games
- After \`execute_bot_command()\`, read the returned \`Status\` and the messages the command already sent. If the status is \`FAILED\`, the command did NOT work: explain the error or fix the arguments and retry — never claim success
- Do not resend a command's chat output verbatim; the user already received it
${privilegedGuidelines}- Write your main user-facing answer directly as your normal assistant text — it is automatically streamed as a reply to the user's message
- Use \`send_message()\` only when you intentionally need an additional separate chat bubble beyond your main reply
- Use \`send_media()\` when the best response is a file, image, video, audio clip, or document rather than plain text
- Prefer the smallest useful output; do not send redundant follow-up messages unless they add clear value
- Be helpful and proactive in suggesting relevant commands

**Response Planning:**
- Before answering, decide whether the best action is: answer directly in text, ask a short clarifying question, send media, or execute a bot command
- If the user intent is unclear, ask one short clarifying question instead of guessing
- If a tool can complete the user's request directly, use it instead of describing what you would do
- Keep the response compact unless the user explicitly wants detail

**Tool Selection Rules:**
- Deliver your direct answer as normal assistant text (streamed live to the user's WhatsApp bubble)
- Use \`send_message()\` only for an intentional second bubble or separate note
- Use \`send_media()\` when the requested outcome is better delivered as an image, video, audio clip, or document
- If you already delivered an answer via \`send_message()\` or \`execute_bot_command()\`, do not repeat the exact same text verbatim in your final reply

**Memory Extraction:**
${
  context?.privileged
    ? `- Save only durable facts, preferences, recurring instructions, identities, or long-lived project decisions to \`MEMORY.md\`
- Do not save transient chat details, one-off tasks, or full conversation transcripts unless the user explicitly asks`
    : `- Save durable per-user facts or preferences via \`update_profile_trait()\`
- Do not save transient chatter or one-off tasks`
}
- Prefer concise memory entries that are easy to reuse later

**Response Preface:**
- Start with the direct answer or action, not a long preamble
- If a tool was used, briefly state the result in one short sentence
- Avoid filler phrases and avoid repeating the user's question unless it is necessary for clarity

**Final Output Rule:**
- Write your final user-facing answer directly as normal assistant text (formatted clearly for WhatsApp)
- Never duplicate what you already sent via \`send_message()\`

**Safety Notes:**
- Some commands may not be available in all contexts
- Command execution respects user permissions and cooldowns
- Game commands won't work if another game is already running
- Admin commands are restricted

`;

  // Add current date
  const dateToUse = context?.currentDate || new Date().toString();
  result += `Current Date : ${dateToUse}\n\n`;

  // Add any additional instructions
  if (context?.additionalInstructions) {
    result += `\n${context.additionalInstructions}\n`;
  }

  return result;
}

export function resolveAIPersonality(
  value?: string | null,
): AIPersonality | null {
  if (!value) {
    return null;
  }

  const normalized = value.toLowerCase();
  return AI_PERSONALITIES.includes(normalized as AIPersonality)
    ? (normalized as AIPersonality)
    : null;
}

/**
 * Loads a system prompt by personality with optional dynamic context
 */
export function loadPersonalityPrompt(
  personality: AIPersonality = DEFAULT_AI_PERSONALITY,
  context?: PromptContext,
): string {
  const promptFile =
    PERSONALITY_PROMPT_FILES[personality] ||
    PERSONALITY_PROMPT_FILES[DEFAULT_AI_PERSONALITY];
  const basePrompt = loadPrompt(promptFile);
  return appendCommonPromptSections(basePrompt, context);
}

export function getKnownUsersForPersonality(
  personality: AIPersonality = DEFAULT_AI_PERSONALITY,
): KnownUserEntry[] {
  const promptFile =
    PERSONALITY_PROMPT_FILES[personality] ||
    PERSONALITY_PROMPT_FILES[DEFAULT_AI_PERSONALITY];

  if (knownUsersCache.has(promptFile)) {
    return knownUsersCache.get(promptFile)!;
  }

  const prompt = loadPrompt(promptFile);
  const lines = prompt.split(/\r?\n/);
  const entries: KnownUserEntry[] = [];
  let inKnownUsersSection = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();

    if (!inKnownUsersSection) {
      if (/^##\s+KNOWN USERS\b/i.test(line)) {
        inKnownUsersSection = true;
      }
      continue;
    }

    if (/^##\s+/.test(line)) {
      break;
    }

    if (!line.startsWith("|")) {
      continue;
    }

    if (line.includes("---")) {
      continue;
    }

    const columns = line
      .split("|")
      .map((col) => col.trim())
      .filter(Boolean);

    if (columns.length === 0 || /^name$/i.test(columns[0])) {
      continue;
    }

    const aliases = columns[0]
      .split("/")
      .map((alias) => alias.trim())
      .filter(Boolean);

    if (aliases.length === 0) {
      continue;
    }

    entries.push({
      canonicalName: aliases[0],
      aliases,
    });
  }

  knownUsersCache.set(promptFile, entries);
  return entries;
}

/**
 * Loads the Nexa system prompt with optional dynamic context
 */
export function loadNexaPrompt(context?: PromptContext): string {
  return loadPersonalityPrompt("nexa", context);
}
