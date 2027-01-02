# SYSTEM_MAP.md

## Metadata
- **map_version**: 1.4.0
- **last_updated**: 2027-01-02
- **last_updated_by**: agent/bcdfffd8-1a52-4a36-aad7-fc5e6696f24e

## Project Overview
WhatsApp bot with AI integration and modular command system. Built with TypeScript/Bun, using Baileys for WhatsApp connectivity and Hono for the API dashboard. Production and Docker execute the TypeScript sources directly (`bun src/index.ts`); there is no compile step and no `dist/` build. Built-in command classes ship as code, while admins can manage data-only custom commands and built-in overrides from the web console (Mongo-backed).

## Tech Stack
- **Language**: TypeScript (executed directly by Bun; `tsc --noEmit` is typecheck-only)
- **Runtime**: Bun 1.3.14 (dev, test, production and Docker — pinned)
- **Package Manager**: Bun
- **Main Libraries**:
  - `baileys`: WhatsApp Web API
  - `hono`: Web framework for API and dashboard
  - `mongodb`: Persistence (auth, sessions, config, stats)
  - `ai`, `@ai-sdk/openai-compatible`: AI integration (Sumopod OpenAI-compatible gateway)
  - `@ai-sdk/mcp`: MCP client for `!ai` (pinned to the release that shares `@ai-sdk/provider-utils` with `ai`; bump them together)
  - `sharp`, `jimp`: Image processing
  - `qrcode`, `jsqr`: QR code generation and decoding
  - `highlight.js`: Syntax highlighting for local code snapshots
  - `node-cron`: Task scheduling
  - `zod`: Schema validation

## Environment Variables
| Variable | Description |
| :--- | :--- |
| `MONGO_URI` | MongoDB connection string |
| `SUMOPOD_API_KEY` | API key for Sumopod AI (OpenAI-compatible) |
| `SUMOPOD_BASE_URL` | Base URL for Sumopod AI (default: `https://ai.sumopod.com/v1`) |
| `AI_MODEL` | Default AI model key or ID (`glm`/`glm-5.3-flash` default, `deepseek`/`deepseek-v4.1-flash-1214`) |
| `TAVILY_API_KEY` | API key for Tavily search |
| `EXA_API_KEY` | API key for Exa search and extract (primary) |
| `SAUCENAO_API_KEY` | Optional API key for SauceNAO artwork reverse-search in `!sauce` (falls back to free `trace.moe` when unset) |
| `API_USERNAME` | Username for Hono API basic auth |
| `API_PASSWORD` | Password for Hono API basic auth |
| `DASHBOARD_PORT` | Port for the Hono dashboard (default: 5000) |
| `SEND_MESSAGE_MAX_LENGTH` | Max characters for `/api/send-message` text (default: 4096) |
| `SEND_MESSAGE_RATE_MAX` | Max `/api/send-message` requests per IP per window (default: 60) |
| `SEND_MESSAGE_RATE_WINDOW_MS` | Rate-limit window for `/api/send-message` in ms (default: 60000) |
| `POSE_MCP_RO` | PoseOS MCP read-only token, used for members of `POSE_WORKER_GROUP_JID` |
| `POSE_MCP_FA` | PoseOS MCP full-access token, used for `POSE_ADMIN_JID` |
| `POSE_WORKER_GROUP_JID` | WhatsApp group whose members get read-only PoseOS access in `!ai` |
| `POSE_ADMIN_JID` | WhatsApp JID(s) with full PoseOS access in `!ai` (comma-separated) |
| `AI_NORMAL_TIMEOUT_MS` | Max total timeout for normal `!ai` turns in ms (optional, default: 420000) |
| `AI_DEEP_RESEARCH_TIMEOUT_MS` | Max total timeout for deep-research `!ai` turns in ms (optional, default: 600000) |
| `AI_IDLE_TIMEOUT_MS` | Per-step/idle inactivity timeout for `!ai` turns in ms (optional, default: 180000) |
| `AI_DOCUMENT_READ_TIMEOUT_MS` | Max timeout for `prepareSource` document/article reading in `!ai` (optional, default: 300000) |
| `MCP_CONNECT_TIMEOUT_MS` | MCP server connection/tool-discovery timeout in ms (optional, default: 15000) |
| `MCP_CALL_TIMEOUT_MS` | Individual MCP tool call timeout in ms (optional, default: 90000) |

## Entry Points
| Type | File | Description |
| :--- | :--- | :--- |
| Bot | `src/index.ts` | Main entry point for starting the WhatsApp bot |
| API | `src/api.ts` | Entry point for the Hono HTTP server |

## Core Architecture
- **Application Layer (`src/app`)**: Bot client management, message routing, and command handling.
- **Domain Layer (`src/domain`)**: Business logic and services (AI, Sessions, VIP, Games).
- **Infrastructure Layer (`src/infrastructure`)**: External integrations (DB, Web server, Config).
- **Shared Layer (`src/shared`)**: Utilities, logger, and common types.

## File Registry

### Application Layer
| Path | Purpose | Exports | #layer | #domain |
| :--- | :--- | :--- | :--- | :--- |
| `src/app/client/BotClient.ts` | Manages WA connections (Baileys v7.4.0 disconnect classification, `(remoteJid, id, fromMe)` message index, explicit `recentMessageCache`, incoming call auto-reject listener) and routes interactive taps, location replies, sound-sticker audio replies, and sticker-pack passive media | `BotClient`, `classifyDisconnectAction`, `ensureMessagesIndexes`, `DEFAULT_RECENT_MESSAGE_CACHE`, `DisconnectAction` | #app | #bot |
| `src/app/handlers/callAutoReject.ts` | Auto-rejects incoming WhatsApp voice/video call offers (skips offline catch-up, dedupes call IDs, declines group calls silently) and sends a polite rate-limited reply to 1:1 callers | `handleIncomingCalls`, `createCallAutoRejectHandler`, `buildCallRejectReply`, `CALL_DEDUPE_TTL_SECONDS`, `CALL_REPLY_COOLDOWN_SECONDS` | #app | #bot |
| `src/app/commands/StickerCommand.ts` | Converts images, videos, and GIFs to stickers. `--audio` extracts sound from a video or asks for a separate track for an image or WebP sticker | `StickerCommand` | #app | #utils |
| `src/app/handlers/stickerAudioReplies.ts` | Pairs an image or sticker with a voice note or audio file through a two-minute prompt using NodeCache, Baileys media downloads, and the sticker worker | `requestStickerAudio`, `takeStickerAudioDraft`, `handleStickerAudioReply` | #app | #utils |
| `src/app/handlers/stickerPackSessions.ts` | Manages 10-minute sticker pack builder sessions (PN/LID aware, max 30 items / 30 MB / 256 KB pack sound), passive media ingestion, 512×512 PNG tray cover generation, and `stickerPack`/`audioStickerPack` payload assembly | `getStickerPackSession`, `createStickerPackSession`, `clearStickerPackSession`, `addMediaToStickerPack`, `buildCoverPngFromBuffer`, `buildStickerPackMessageContent`, `handleStickerPackPassiveMedia`, `MAX_PACK_STICKERS` | #app | #utils |
| `src/app/handlers/interactiveRouter.ts` | Safely routes Baileys 7.4.0 interactive taps (`cmd:*` with 1.2s duplicate debounce and cooldown bypass for 2nd-step continuations, single-use owner+chat bound `mcp:approve/cancel:*` & `dl:*` tokens, and cross-chat Group→DM / multi-member `form_message` submissions for all 6 forms with stateless answer inference and title normalization) | `registerMcpConfirmation`, `registerPendingForm`, `registerPendingDownloadUrl`, `inferFormKindFromAnswers`, `buildCommandFromFormAnswers`, `handleInteractiveResponse` | #app | #bot |
| `src/app/handlers/locationReplies.ts` | Manages 5-minute single-use `requestLocation` prompts (PN/LID aware with cross-chat Group→DM fallback) with plain-text fallback and dispatches incoming `locationMessage`/`liveLocationMessage` pins to registered feature callbacks (`gempa`, `tix`) | `registerLocationCallback`, `extractLocationFromMessage`, `requestUserLocation`, `handlePendingLocationReply` | #app | #utils |
| `src/app/commands/StickerPackCommand.ts` | `!stickerpack` — Creates, extracts (`readStickerPack`), and repacks native WhatsApp Sticker Packs including sound sticker packs (`create`, `add`, `cover`, `status`, `done`, `cancel`, `extract`, `repack`) | `StickerPackCommand`, `parseExtractRange` | #app | #utils |
| `src/app/commands/PollCommand.ts` | `!poll` — Creates dynamic WhatsApp polls (`allowAddOption: true`), appends options via `addPollOption` (`!poll add`), and generates movie (`!poll tix`) or party RPG (`!poll rpg`) voting polls | `PollCommand`, `parsePollInput`, `resolveTargetPollKey`, `rememberLatestPollKey`, `getLatestPollKey` | #app | #utils |
| `src/app/handlers/CommandHandler.ts` | Dispatches commands through the shared command registry: core commands, permissions, VIP/roles, cooldowns (bypassing lightweight interactive menu openers and explicit `bypassCooldown` continuations), AI tool execution, help/games listing | `CommandHandler`, `isInteractiveMenuOpener`, `HELP_QUICK_ACTIONS` | #app | #bot |
| `src/app/handlers/CommandInterface.ts` | Command structure definitions (`commandClass` optional since data-only custom commands have no class) | `CommandInterface`, `CommandInfo` | #app | #bot |
| `src/app/handlers/DynamicCommand.ts` | Executes an admin-created data-only custom command by rendering its stored `{{placeholder}}` response template (never executes web-supplied code) | `DynamicCommand` | #app | #bot |
| `src/app/handlers/CooldownManager.ts` | Manages command rate limits | `CooldownManager` | #app | #bot |
| `src/app/commands/QuoteChatCommand.ts` | `!qc` — Renders dark/light WhatsApp-style quote chat bubble as WebP sticker or PNG | `QuoteChatCommand` | #app | #general |
| `src/app/commands/BratCommand.ts` | `!brat` — Renders Brat-style text as static/animated WebP sticker (`--anim`) or PNG (`--img`) | `BratCommand` | #app | #general |
| `src/app/commands/QrCommand.ts` | `!qr` — Generates QR PNG (with optional center logo & `--ec L/M/Q/H` error correction) and decodes QR codes from attached/quoted images | `QrCommand` | #app | #utils |
| `src/app/commands/PaletteCommand.ts` | `!palette` — Extracts dominant colors (HEX/RGB) from images and renders a swatch PNG card | `PaletteCommand` | #app | #utils |
| `src/app/commands/CodeSnapshotCommand.ts` | `!code` — Renders syntax-highlighted One Dark macOS code snapshot PNG cards locally | `CodeSnapshotCommand` | #app | #utils |
| `src/app/commands/DiagramCommand.ts` | `!diagram` — Renders Mermaid, PlantUML, Graphviz, and D2 diagrams to PNG (solid white background default, `--nobg` transparent, `--doc` document delivery) via kroki.io / mermaid.ink | `DiagramCommand` | #app | #utils |
| `src/app/commands/GempaCommand.ts` | `!gempa` — BMKG latest/recent/felt earthquakes + shakemap PNG and per-group `!gempa alert on/off` | `GempaCommand` | #app | #utils |
| `src/app/commands/SauceCommand.ts` | `!sauce` — Multi-source anime/artwork reverse image search (SauceNAO + trace.moe) | `SauceCommand` | #app | #utils |
| `src/app/commands/DiskonCommand.ts` | `!diskon` — PC game deals via CheapShark API with estimated IDR pricing | `DiskonCommand` | #app | #utils |
| `src/app/commands/LiburCommand.ts` | `!libur` — Indonesian national holidays & next-holiday countdown | `LiburCommand` | #app | #utils |
| `src/app/commands/AudioFxCommand.ts` | `!audiofx` — Applies FFmpeg audio effects (`bass`, `nightcore`, `slowed`, `8d`, `robot`, `chipmunk`, `deep`, `reverse`, `earrape`), sending mono OGG/Opus audio via `{ url }` or MP3 document (`--file`), with non-destructive 5-min pending media cache (`getPendingAudioSource`) for multi-effect testing | `AudioFxCommand`, `AUDIO_FX_PRESETS`, `applyAudioEffect`, `applyAudioEffectToFile`, `rememberPendingAudioSource`, `getPendingAudioSource`, `takePendingAudioSource` | #app | #utils |
| `src/app/commands/TrimCommand.ts` | `!trim` — Trims video or audio by timestamp range via FFmpeg | `TrimCommand`, `parseMediaTimestamp`, `formatSecondsClock` | #app | #utils |
| `src/app/commands/SahamCommand.ts` | `!saham` — Stock/crypto/IHSG quote and local PNG price chart via Yahoo Finance | `SahamCommand` | #app | #utils |
| `src/app/commands/CompareCommand.ts` | `!compare` — Multi-ticker normalized % performance comparison chart PNG (2–5 tickers) | `CompareCommand` | #app | #utils |
| `src/app/commands/WordCloudCommand.ts` | `!wordcloud` — Generates chat word cloud PNG from MongoDB `messages` (Group & DM, 1d–7d, `@user`) | `WordCloudCommand`, `tokenizeForWordCloud` | #app | #general |
| `src/app/commands/TldrCommand.ts` | `!tldr` — AI summarizer for web URLs, YouTube transcripts (`yt-dlp`), quoted text, and PDF/TXT docs | `TldrCommand`, `isYouTubeUrl`, `extractFirstUrl`, `parseVttToPlainText` | #app | #ai |

### Domain Layer
| Path | Purpose | Exports | #layer | #domain |
| :--- | :--- | :--- | :--- | :--- |
| `src/domain/services/AIConversationService.ts` | Manages AI chat history scoped per `${jid}:${user}` (30 min TTL) with background auto-summarization | `AIConversationService`, `buildConversationSessionKey`, `AIMessage`, `AIConversationSession` | #domain | #ai |
| `src/domain/services/AIProviderRouterService.ts` | Routes AI requests to Sumopod OpenAI-compatible models (`glm-5.3-flash` default, `deepseek-v4.1-flash-1214`) | `AIProviderRouterService`, `AIProviderName`, `AIProviderRoute` | #domain | #ai |
| `src/domain/services/AIResponseService.ts` | Generates AI responses | `AIResponseService` | #domain | #ai |
| `src/domain/services/BotConfigService.ts` | Manages dynamic bot configuration in DB | `BotConfigService` | #domain | #config |
| `src/domain/models/CommandDefinition.ts` | Types, Zod schemas, name/alias rules and constants for stored commands (custom commands + built-in overrides) | `CORE_COMMAND_NAMES`, `COMMAND_NAME_PATTERN`, `MAX_COMMAND_RESPONSE_LENGTH`, `createCustomCommandSchema`, `updateCustomCommandSchema`, `updateBuiltinCommandSchema`, `CustomCommandDefinition`, `StoredCommandRecord` | #domain | #config |
| `src/domain/services/CommandRegistryService.ts` | Merges built-in commands with Mongo overrides/custom commands; name/alias collision validation, template validation, 30 s cache TTL, sync lookups for the message hot path | `CommandRegistryService`, `CommandRegistry`, `RuntimeCommandInfo`, `CommandConflictError`, `CommandNotFoundError`, `CommandStoreUnavailableError`, `CommandValidationError` | #domain | #config |
| `src/domain/services/CommandStore.ts` | Persistence boundary for stored command records (fakeable in tests) | `CommandStore` | #domain | #config |
| `src/domain/services/CommandUsageService.ts` | Tracks command usage statistics | `CommandUsageService` | #domain | #stats |
| `src/domain/services/FreeGamesService.ts` | Checks and notifies about free games | `FreeGamesService` | #domain | #games |
| `src/domain/services/FreeGamesFormatter.ts` | Shared GamerPower UTC end-date parser, message formatter, and Baileys 7.4.0 offer card sender with live countdown for `!freegames` and scheduler | `parseFreeGamesEndDate`, `formatFreeGamesEndDateLabel`, `formatFreeGamesMessage`, `sendFreeGameOffer` | #domain | #games |
| `src/domain/services/ScheduledMessageService.ts` | Validates, sends (`scheduledTimestamp`), and cancels (`unscheduleMessage`) Baileys native scheduled messages plus MongoDB `scheduled_announcements` store | `validateScheduledTime`, `parseScheduleTimestamp`, `scheduleNativeMessage`, `cancelNativeMessage`, `ScheduledAnnouncementStore`, `ScheduledAnnouncement` | #domain | #utils |
| `src/domain/services/GameLeaderboardService.ts` | Manages game leaderboards | `GameLeaderboardService` | #domain | #games |
| `src/domain/services/GroupSettingService.ts` | Manages group-specific settings (including opt-in `freeGamesEnabled` and `gempaAlertEnabled` notifications) | `GroupSettingService` | #domain | #bot |
| `src/domain/services/GempaService.ts` | Fetches & formats BMKG TEWS earthquake data, shakemap images, and Mongo-backed alert dedupe state | `fetchLatestGempa`, `fetchRecentGempaList`, `fetchFeltGempaList`, `downloadShakemapBuffer`, `formatGempaDetail`, `formatGempaList`, `getLastAlertedGempaDateTime`, `setLastAlertedGempaDateTime` | #domain | #utils |
| `src/domain/services/GameDealsService.ts` | CheapShark PC game deals lookup with cached store map and USD→IDR estimate | `searchGameDeals`, `formatGameDealsMessage`, `getUsdToIdrRate` | #domain | #utils |
| `src/domain/services/HolidayService.ts` | Indonesian national holiday lookup with primary/fallback APIs, 24 h cache, and Jakarta countdown | `fetchIndonesianHolidays`, `formatHolidayResponse`, `getJakartaTodayIso`, `daysBetweenIsoDates`, `formatIndonesianHolidayDate` | #domain | #utils |
| `src/domain/services/FinanceService.ts` | Yahoo Finance chart fetcher with IDX/US/crypto/IHSG symbol resolution and SVG→PNG stock/compare charts | `fetchStockSeries`, `buildCandidateSymbols`, `parseStockRange`, `renderStockChartPng`, `renderCompareChartPng`, `formatStockSummary`, `formatCompareSummary` | #domain | #utils |
| `src/domain/services/SauceService.ts` | Multi-source reverse image search via SauceNAO (optional key) and trace.moe with fallback links | `searchImageSauce`, `searchTraceMoe`, `searchSauceNao`, `formatSauceResult` | #domain | #utils |
| `src/domain/services/VisualRenderService.ts` | Pure-TS + `sharp` SVG→PNG/WebP renderers for `!qc`, `!brat` (static/anim), `!qr` (logo & EC levels), `!palette`, `!code`, `!diagram`, and `!wordcloud` | `renderQuoteChatPng`, `renderBratPng`, `renderBratAnimatedSticker`, `generateQrPng`, `normalizeQrEcLevel`, `decodeQrFromImage`, `extractDominantPalette`, `renderPaletteCardPng`, `renderCodeSnapshotPng`, `finalizeDiagramPng`, `renderDiagramPng`, `normalizeDiagramType`, `renderWordCloudPng` | #domain | #utils |
| `src/domain/services/HangmanGameService.ts` | Logic for Hangman game | `HangmanGameService` | #domain | #games |
| `src/domain/services/IGRSService.ts` | Integration with IGRS (game ratings) | `IGRSService` | #domain | #games |
| `src/domain/services/ReminderService.ts` | Manages user reminders | `ReminderService` | #domain | #utils |
| `src/domain/services/rpg/RpgEngine.ts` | Text RPG rules engine: movement, combat, items, deltas, defeat, party turns, votes | `createSoloRun`, `combatAction`, `partyCombatAction`, `resolveVote` | #domain | #games |
| `src/domain/services/rpg/RpgPresenter.ts` | Text RPG scenes, choices, party roster and views | `renderScene`, `buildChoices`, `renderPartyStatus` | #domain | #games |
| `src/domain/services/rpg/RpgRunService.ts` | MongoDB persistence for RPG runs (solo + party) | `RpgRunService` | #domain | #games |
| `src/domain/services/rpg/rpgContent.ts` | Static folklore world, archetypes, items and bestiary | `buildStaticRooms`, `RPG_WORLD` | #domain | #games |
| `src/domain/services/rpg/rpgRules.ts` | Pure RPG rules: dice, checks, damage, XP, inventory | `attackRoll`, `damageFor`, `gainXp` | #domain | #games |
| `src/domain/services/rpg/rpgSchemas.ts` | Zod contracts for RPG AI intent/narration/world/journal | `rpgIntentSchema`, `rpgSceneSchema`, `rpgWorldSchema` | #domain | #ai |
| `src/domain/services/rpg/RpgNarratorService.ts` | AI intent parsing, scene narration and journal compression (prose only) | `RpgNarratorService` | #domain | #ai |
| `src/domain/services/rpg/RpgWorldService.ts` | One-shot world bible generation with static fallback | `RpgWorldService` | #domain | #ai |
| `src/domain/services/rpg/RpgMapRenderer.ts` | Deterministic parchment map SVG → PNG with cache and text fallback | `renderMapPng`, `buildMapSvg` | #domain | #games |
| `src/domain/services/rpg/mapTheme.ts` | Map palette, medallion glyphs and terrain decoration | `MAP`, `medallionGlyph`, `terrainGlyph` | #domain | #games |
| `src/domain/services/SessionService.ts` | Manages user/group game sessions | `SessionService` | #domain | #bot |
| `src/domain/services/TixService.ts` | Integration with the unofficial TIX catalog API (cities, movies, catalog, theaters, schedules) | `TixService`, `findMoviesByTitle`, `jakartaDate` | #domain | #utils |
| `src/domain/services/UserPreferenceService.ts` | Manages user-specific preferences and structured memory graph | `UserPreferenceService`, `UserPreference` | #domain | #bot |
| `src/domain/services/VIPService.ts` | Manages VIP status and benefits | `VIPService` | #domain | #bot |

### Infrastructure Layer
| Path | Purpose | Exports | #layer | #domain |
| :--- | :--- | :--- | :--- | :--- |
| `src/infrastructure/config/auth.ts` | MongoDB-backed auth state for Baileys (`get`/`set` with `deleteOne` on null, `clear`, streaming `listIds`/`list` with `sender-key` prefix-collision guard for `message-secret` cleanup) | `useMongoDBAuthState`, `createMongoKeyStore`, `serializeAuthData`, `deserializeAuthData`, `AuthDocument`, `MongoKeysCollection` | #infra | #config |
| `src/infrastructure/config/commandRegistry.ts` | Process-wide command registry singleton shared by the bot handler and the HTTP API (an admin edit is visible to the running bot immediately) | `getCommandRegistry`, `resetCommandRegistryForTests` | #infra | #config |
| `src/infrastructure/config/config.ts` | Static and dynamic config initialization | `BotConfig`, `getCurrentConfig` | #infra | #config |
| `src/infrastructure/config/mongo.ts` | Atomic MongoDB client connection management | `getMongoClient`, `isMongoConnected`, `getActiveMongoClient` | #infra | #infra |
| `src/infrastructure/config/mongoCommandStore.ts` | Mongo implementation of `CommandStore` (`bot_commands` collection, lazy client access, unique name index) | `MongoCommandStore` | #infra | #config |
| `src/infrastructure/config/scheduler.ts` | Initializes cron jobs | `scheduleVIPCleanup`, etc. | #infra | #bot |
| `src/infrastructure/web/adminConsoleCommandsBody.ts` | Admin console Commands section markup (toolbar, registry table, and slide-over create/edit drawer) | `ADMIN_CONSOLE_COMMANDS_BODY` | #infra | #web |
| `src/infrastructure/web/adminConsoleCommandsStyles.ts` | Admin console Commands section & slide-over drawer stylesheet string | `ADMIN_CONSOLE_COMMANDS_STYLES` | #infra | #web |
| `src/infrastructure/web/adminConsoleCommandsScript.ts` | Admin console Commands client logic (self-contained IIFE; `textContent` only; supports Escape & backdrop drawer close) | `ADMIN_CONSOLE_COMMANDS_SCRIPT` | #infra | #web |
| `src/infrastructure/web/adminConsolePage.ts` | HTML rendering for admin dashboard (Fraunces + Manrope + JetBrains Mono, zero-flash Light/Dark theme bootstrap) | `renderAdminConsoleHtml` | #infra | #web |
| `src/infrastructure/web/adminConsoleBody.ts` | Admin console App Shell markup (left navigation rail, mobile drawer, summary strip, tabbed workspace panels, tactile switches) | `ADMIN_CONSOLE_BODY` | #infra | #web |
| `src/infrastructure/web/adminConsoleStyles.ts` | Admin console stylesheet string (editorial Light + obsidian Dark theme tokens, responsive rail/drawer, hairline layout) | `ADMIN_CONSOLE_STYLES` | #infra | #web |
| `src/infrastructure/web/adminConsoleScript.ts` | Admin console client logic (hash-synced tab views, mobile drawer, Light/Dark theme persistence, SSE QR/log streams, config/roles/analytics APIs) | `ADMIN_CONSOLE_SCRIPT` | #infra | #web |
| `src/infrastructure/web/commandRoutes.ts` | Hono routes for command management (list/create/update/delete/reset) behind Basic Auth | `registerCommandRoutes`, `toPublicCommandView`, `PublicCommandView` | #infra | #web |
| `src/infrastructure/mcp/mcpServers.ts` | Registry of MCP servers available to `!ai`, including PoseOS primary-workspace detection (`isPosePrimaryChat`), admin/worker access rules, and implicit PoseOS-default guidance | `MCP_SERVERS`, `McpServerDefinition`, `McpAccessContext`, `McpGrant`, `resolvePoseAccessLevel`, `isPosePrimaryChat` | #infra | #ai |
| `src/infrastructure/mcp/McpToolService.ts` | Pools MCP connections per server and access level (env-overridable connect/call timeouts, 12-min retire delay matching long AI turns), prioritizes `isPrimary` workspaces with a compact tool catalog ahead of secondary servers, exposes deferred tools to `AskAICommand`, and holds `confirm: true` calls until the user's next message | `loadMcpTools`, `getPendingConfirmations`, `clearPendingConfirmations`, `LoadedMcpTools`, `resetMcpStateForTests` | #infra | #ai |

### Shared Layer & Root
| Path | Purpose | Exports | #layer | #domain |
| :--- | :--- | :--- | :--- | :--- |
| `src/index.ts` | Bot entry point | None | #app | #bot |
| `src/api.ts` | API entry point and routes (`createApiApp`, `startApiServer`, true streaming `/downloads/:token`, leak-free SSE streams) | `createApiApp`, `startApiServer`, `broadcastQRUpdate`, `getActiveStreamCounts` | #infra | #web |
| `src/shared/logger/logger.ts` | Custom logging with buffer and redaction | `Logger`, `logBuffer` | #shared | #utils |
| `src/shared/types/types.ts` | Common TypeScript types | `Session`, `WebSocketInfo` | #shared | #types |
| `src/shared/utils/ai_tools.ts` | Consolidated helper and agent tools for AI interactions (filesystem, command exec, web search, web fetch, web extract) | `setCommandHandler`, `get_bot_commands`, `get_command_help`, `execute_bot_command`, `send_chat_message`, `reply_chat_message`, `send_chat_media`, `web_search`, `web_extract`, `list_files`, `read_file`, `write_file`, `delete_file`, `read_memory`, `update_memory`, `exec_command`, `web_fetch` | #shared | #ai |
| `src/shared/utils/ai_feature_tools.ts` | Native deferred AI tools (`get_bmkg_gempa`, `get_game_deals`, `get_indonesian_holidays`, `get_stock_quote`, `compare_stocks`, `send_qr_code`, `send_diagram`, `send_code_snapshot`, `send_brat_sticker`) wired directly into `AskAICommand` | `createNativeFeatureTools`, `NATIVE_FEATURE_TOOL_EMOJIS`, `NativeToolChatContext` | #shared | #ai |
| `src/shared/utils/mediaHelper.ts` | Shared media download (direct/quoted), quoted text/context extraction, group/bot admin checks, and Baileys-compliant `buildMediaMessageContent` builder (including document `previewImage`/`pageCount`) | `downloadMediaFromMessageOrQuote`, `getQuotedContext`, `extractPlainTextFromMessage`, `getContextInfo`, `isGroupAdminOrBotAdmin`, `buildMediaMessageContent`, `WHATSAPP_AUDIO_MIMETYPE`, `MediaMessageInput`, `DEFAULT_MAX_MEDIA_BYTES` | #shared | #utils |
| `src/shared/utils/interactiveHelper.ts` | Typed Baileys 7.4.0 wrappers for `replyButtons`, `list`, `interactive.form`, and `limitedTimeOffer` offer cards (omitting `cta_copy` alongside `limitedTimeOffer` for Android 1:1 compatibility) with safe WA limit truncation, plain-text/image fallback, `quotedRemoteJid` extraction, and resilient `form_message` answer/body.text fallback parsing | `sendReplyButtons`, `sendListMessage`, `sendInteractiveForm`, `sendOfferCard`, `normalizeInteractiveTap`, `truncateLabel` | #shared | #utils |
| `src/shared/utils/geoHelper.ts` | Haversine distance, Indonesian 8-wind compass direction, BMKG coordinate parsing (`Coordinates`/`LS`/`LU`/`BT`/`BB`), 60+ Indonesian city coordinates, nearest TIX city matching, and theater distance sorting | `haversineKm`, `compassDirectionId`, `parseCoordinateString`, `parseBmkgCoordinates`, `findNearestTixCity`, `sortTheatersByDistance`, `INDONESIAN_CITY_COORDS` | #shared | #utils |
| `src/shared/utils/ffmpeg.ts` | FFmpeg media preparation (`prepareWhatsAppVideo` H.264/AAC, `prepareWhatsAppAudio` mono OGG/Opus with `-c:a libopus -ac 1 -avoid_negative_ts make_zero`, `convertMp3ToOgg`, `convertVideoFileToAudioFile`, `convertVideoToAudio`) | `prepareWhatsAppVideo`, `prepareWhatsAppAudio`, `convertMp3ToOgg`, `convertVideoFileToAudioFile`, `convertVideoToAudio`, `WHATSAPP_AUDIO_MIMETYPE`, `WHATSAPP_AUDIO_FFMPEG_FLAGS` | #shared | #utils |
| `src/shared/utils/pushNameStore.ts` | Caches and resolves WhatsApp sender `pushName` across PN/LID identities (in-memory cache, MongoDB `messages`, and `groupMetadata`) so `!qc` prioritizes pushName over raw LIDs | `rememberPushName`, `getCachedPushName`, `normalizeJidKey`, `resolveSenderDisplayName`, `clearPushNameCacheForTests` | #shared | #utils |
| `src/shared/utils/svgHelper.ts` | XML escaping, text wrapping, single-quoted font stacks, and `sharp` SVG→PNG rendering | `escapeXml`, `wrapTextLines`, `renderSvgToPng`, `SANS_FONT_STACK`, `MONO_FONT_STACK` | #shared | #utils |
| `src/shared/utils/ai_agent_tools.ts` | [DELETED 2026-06-16] Filesystem, execution and web tools for AI agents | N/A | #shared | #ai |
| `src/shared/utils/whatsapp_formatter.ts` | Formats standard Markdown (protecting code blocks/inline code and converting tables) to WhatsApp styling and splits long replies cleanly | `formatResponseForWhatsApp`, `splitWhatsAppMessage` | #shared | #utils |
| `src/shared/utils/aiReplyTracker.ts` | Tracks AI-sent WhatsApp message IDs (24 h TTL) for reply-to-bot continuation in DM and groups | `trackAIMessageId`, `isTrackedAIMessageId`, `clearTrackedAIMessagesForTests` | #shared | #ai |
| `src/shared/utils/documentExtractor.ts` | Extracts text from text/code files and PDFs (`unpdf`, <= 2 MB, <= 15k chars) for AI prompts | `MAX_AI_DOCUMENT_BYTES`, `MAX_AI_DOCUMENT_CHARS`, `isSupportedAIDocument`, `extractTextFromDocumentBuffer` | #shared | #ai |
| `src/shared/utils/ytdlp.ts` | YouTube download utility | `ytdlp` | #shared | #utils |
| `src/shared/utils/stickerProcessor.ts` | Encodes WebP stickers, converts audio or video to up to 10 seconds of mono Opus, writes pack and sound metadata, and preserves the animation background of reused stickers | `addExif`, `createSticker`, `createAnimatedSticker`, `extractStickerAudio`, `normalizeStickerWebp` | #shared | #utils |
| `src/shared/utils/soundSticker.ts` | Sends animated sound stickers via Baileys native `{ sticker, sound, isAnimated }` `sendMessage` API | `sendSoundSticker` | #shared | #utils |
| `tests/soundSticker.test.ts` | Verifies standalone MP3/video audio extraction, native Baileys `sendSoundSticker` delegation, real `generateWAMessage` `audioStickerMessage` encoding + BSON round-trip, and video compression | N/A | #tests | #utils |
| `tests/stickerAudioReplies.test.ts` | Checks draft ownership, expiration, and single use through the audio-reply handlers | N/A | #tests | #utils |
| `tests/aiProviderRouter.test.ts` | Verifies Sumopod OpenAI-compatible URL normalization, model alias resolution, default/selected routing, and missing API key error handling | N/A | #tests | #ai |
| `tests/whatsappFormatter.test.ts` | Verifies code-block protection, Markdown table conversion, and balanced chunk splitting | N/A | #tests | #utils |
| `tests/aiHelpers.test.ts` | Verifies AI reply tracking, chat-scoped session keys, and text/PDF document extraction | N/A | #tests | #ai |
| `tests/newFeatureCommands.test.ts` | Verifies discovery of all 16 new commands, real `sharp` PNG renders, QR encode/decode roundtrip, finance ticker/charts, BMKG/deals/holiday/trim/tldr/wordcloud helpers, and native AI tool registration | N/A | #tests | #utils |
| `tests/apiServer.test.ts` | Verifies side-effect-free `createApiApp()`, streaming `/downloads/:token` with HTTP Range support, and SSE stream cleanup + `X-Accel-Buffering: no` | N/A | #tests | #web |
| `tests/baileysUpgrade.test.ts` | Verifies Baileys v7.2.0 MongoDB auth key store (`message-secret`, `deleteOne`, `listIds`/`list`, prefix collision guard, fallback) and `BotClient` index migration, disconnect classification, and `recentMessageCache` | N/A | #tests | #bot |
| `tests/callAutoReject.test.ts` | Verifies incoming call auto-reject behavior: 1:1 voice/video replies, non-offer & offline filtering, call ID dedupe, per-caller cooldown, silent group decline, and error isolation | N/A | #tests | #bot |
| `tests/mediaMessages.test.ts` | Verifies Baileys `media-messages` alignment: `buildMediaMessageContent`, mono OGG/Opus FFmpeg encoding (`prepareWhatsAppAudio`, `convertMp3ToOgg`, `convertVideoToAudio`), `{ url }` streaming in `send_chat_media`, and `CobaltCommand` `gifPlayback` | N/A | #tests | #utils |
| `tests/documentPreview.test.ts` | Verifies document `previewImage`/`pageCount` builder, auto-reuse on image documents, and SSRF/protocol validation in `send_chat_media` | N/A | #tests | #utils |
| `tests/stickerPack.test.ts` | Verifies sticker pack session isolation (PN/LID), silent vs sound `audioStickerPack` payloads, cover PNG generation, emoji caps, and extract range limits | N/A | #tests | #utils |
| `tests/interactiveFeatures.test.ts` | Verifies `interactiveHelper` limits/fallback, `interactiveRouter` security/single-use MCP tokens, form-to-command translation, and free-game offer cards | N/A | #tests | #bot |
| `tests/interactiveCommandsBatch2.test.ts` | Verifies image-header `replyButtons` fallback, `dl_request`/`cekresi_track`/`kurs_convert` forms & `buildFormNativeFlow`, `dl:<token>:<mode>` single-use routing, `AudioFX` pending media cache, `Saham` range buttons, and `!help <cmd>` quick-run buttons | N/A | #tests | #bot |
| `tests/locationFeatures.test.ts` | Verifies `geoHelper` Haversine/compass/BMKG parsing, nearest TIX city & theater sorting, and PN/LID `locationReplies` consumption | N/A | #tests | #utils |
| `tests/scheduledMessages.test.ts` | Verifies native schedule validation, WIB timestamp parsing, restart-safe `cancelNativeMessage`, and `ReminderService.getUpcoming` exclusion of native reminders | N/A | #tests | #utils |
| `tests/pollCommand.test.ts` | Verifies `PollCommand` parsing/dedupe/bounds, quoted vs latest-chat poll key resolution, and `commandCapture` support for new message kinds | N/A | #tests | #utils |
| `src/shared/utils/sourcePaths.ts` | Resolves worker-only modules from the TypeScript sources (`src/...`) instead of a compiled `dist/` layout | `resolveSourceModule`, `resolveWorkerScriptPath` | #shared | #utils |
| `src/shared/utils/commandLoader.ts` | Runtime-agnostic discovery of built-in command classes at boot: lists `.ts`/`.js` files (skips `.d.ts`/subdirectories) and dynamically imports each `static commandInfo` (dedupes names, warns on invalid exports) | `selectCommandFiles`, `loadBuiltinCommands` | #shared | #utils |
| `src/shared/utils/commandTemplates.ts` | Renders and validates admin-managed `{{placeholder}}` response templates (`args`, `arg1`…`arg9`, `user`, `chat`, `prefix`, `botname`, `date`, `time`, `command`) | `COMMAND_TEMPLATE_PLACEHOLDERS`, `renderCommandTemplate`, `validateCommandTemplate`, `CommandTemplateContext` | #shared | #utils |
| `src/shared/utils/commandCapture.ts` | Socket proxy that records command output, including relayed stickers, so the AI can see deliveries and handled failures (❌ replies) | `createCommandCapture`, `classifyCommandOutcome`, `CapturedCommandMessage` | #shared | #ai |
| `src/shared/utils/groupDirectory.ts` | Joined-group directory: cached group listing, name/JID resolution, and group text sending used by the AI tools and `announce` | `fetchJoinedGroups`, `resolveGroup`, `sendGroupText`, `GroupSummary` | #shared | #utils |
| `src/shared/utils/userRoles.ts` | Role lookup that considers both the JID and LID identities Baileys may attach to a message | `getEffectiveUserIds`, `getUserRolesConsideringAlt`, `isAdminConsideringAlt` | #shared | #utils |

### Documentation
| Path | Purpose | Exports | #layer | #domain |
| :--- | :--- | :--- | :--- | :--- |
| `docs/SEND_MESSAGE_API.md` | Client integration guide for the `/api/send-message` endpoint (auth, JID formats, request/response, rate limits, examples) | N/A | #docs | #api |
| `docs/COMMANDS.md` | Admin guide for command management: built-in vs custom commands, console actions, `{{placeholder}}` templates, limits, `/api/commands` routes/errors, storage/cache, security model, direct-TS runtime notes | N/A | #docs | #api |
| `docs/TEXT_RPG_DESIGN.md` | Design spec for the persistent text RPG (solo + party, engine-authoritative rules, AI narration contracts) | N/A | #docs | #games |

## API Surface
| Method | Path | Description | Auth Required |
| :--- | :--- | :--- | :--- |
| GET | `/admin` | Admin Console Dashboard | Yes |
| GET | `/admin/styles.css` | Admin Console Stylesheet | Yes |
| GET | `/admin/app.js` | Admin Console Client Script | Yes |
| GET | `/admin/commands.js` | Admin Console Commands Client Script | Yes |
| GET | `/api/commands` | List built-in + custom commands with runtime overrides | Yes |
| POST | `/api/commands` | Create a data-only custom command (`201`; validation `400`, collision `409`, Mongo down `503`) | Yes |
| GET | `/api/commands/:name` | Fetch one command (aliases resolve) | Yes |
| PATCH | `/api/commands/:name` | Update a custom command or a built-in override (strict body; rename `400`) | Yes |
| DELETE | `/api/commands/:name` | Delete a custom command (built-ins `409`) | Yes |
| POST | `/api/commands/:name/reset` | Drop a built-in override, restoring code defaults (customs `409`) | Yes |
| GET | `/api/logs` | Fetch recent bot logs | Yes |
| POST | `/api/logs/clear` | Clear log buffer | Yes |
| GET | `/api/logs/stream` | SSE stream for live logs | Yes |
| GET | `/api/command-usage` | Get command usage stats | Yes |
| GET | `/api/leaderboard` | Get game leaderboards | Yes |
| GET | `/api/ops` | Get runtime ops summary | Yes |
| POST | `/api/send-message` | Send a WhatsApp message via bot (basic-auth; validates JID/text, per-IP rate limited) | Yes |
| GET | `/api/config` | Get bot configuration | Yes |
| POST | `/api/config` | Update bot configuration | Yes |
| GET | `/api/qr` | Get current QR code as PNG | Yes |
| GET | `/api/status` | Get bot connection status | Yes |

## Data Models
| Model | Fields | Description |
| :--- | :--- | :--- |
| `Session` | `game`, `data`, `timestamp` | Represents an active user session (e.g. game) |
| `LogEntry` | `id`, `timestamp`, `level`, `message` | In-memory log representation |
| `BotConfig` | `prefix`, `admins`, `aiProvider`, etc. | Core bot settings |
| `StoredBuiltinOverride` (Mongo `bot_commands`) | `_id` (`builtin:<name>`), `kind: "builtin"`, `name`, optional `aliases`, `description`, `helpText`, `cooldown`, `maxUses`, `vipOnly`, `requiredRoles`, `enabled`, `disabledReason`, plus `updatedAt`/`updatedBy` | Per-built-in override merged over the code's `static commandInfo`; absent record = code defaults. Reset deletes it |
| `StoredCustomCommand` (Mongo `bot_commands`) | `_id` (`custom:<name>`), `kind: "custom"`, `name`, `aliases`, `description`, `helpText?`, `category` (`general`/`utility`), `response` (`{{placeholder}}` template), `enabled`, `cooldown?`, `maxUses?`, `vipOnly?`, `requiredRoles?`, `createdBy`/`createdAt`, `updatedBy`/`updatedAt` | Admin-created data-only command; it can only reply with rendered text |
| `PublicCommandView` | `name`, `aliases`, `description`, `helpText?`, `category`, `source` (`builtin`/`custom`), `enabled`, `disabledReason?`, `cooldown?`, `maxUses?`, `vipOnly?`, `requiredRoles?`, `response?`, `updatedAt?`, `updatedBy?` | API/UI projection returned by `/api/commands`; never exposes `commandClass`/`customDefinition` |
| `AuthDocument` | `_id`, `data` (Binary) | MongoDB document for auth credentials |
| `Reminder` (Mongo `reminders`) | `_id`, `userId`, `groupId?`, `message`, `scheduledTime`, `createdAt`, `delivered`, `timezone`, `deliveryMode?` (`"cron"`/`"native"`), `scheduledMessageKey?` | User reminder record; `getUpcoming` filters `deliveryMode !== "native"` so cron never double-sends WhatsApp native scheduled reminders |
| `ScheduledAnnouncement` (Mongo `scheduled_announcements`) | `_id`, `shortId`, `targetJid`, `targetName`, `messagePreview`, `scheduledTime`, `createdBy`, `createdAt`, `status` (`"scheduled"`/`"cancelled"`), `messageKey` | Tracks admin-scheduled native WhatsApp group announcements (7-day post-send TTL) |
| `SendMessageRequest` | `jid`, `text` | Body for `POST /api/send-message` (validated by zod `sendMessageSchema`) |
| `SendMessageResponse` | `success`, `messageId`, `jid`, `requestId` | Success payload for `POST /api/send-message` |

The `bot_commands` collection lives in the Mongo database named by `BotConfig.sessionName`
(default `meowbot`), with a unique index on `name`. There is no migration: the collection
starts empty, and deleting documents (or rolling back the image) leaves inert data behind.

## Conventions
- **Naming**: `PascalCase` for files/classes, `camelCase` for variables/methods.
- **Imports**: Relative with `.js` extension (ESM compatibility).
- **Error Handling**: Standard `try-catch` with custom `Logger`.
- **Global State**: `globalThis.__botClient` used to share bot instance with API.
- **Gotcha**: `getMongoClient` uses a promise-based lock to prevent `MongoNotConnectedError` during concurrent initialization.
- **Gotcha**: To prevent `MongoNotConnectedError` when the database client is recreated, avoid caching `db` or `collection` objects in asynchronous closures; fetch them dynamically from the active client on each request.
- **Convention**: AI routing uses Sumopod's OpenAI-compatible endpoint (`https://ai.sumopod.com/v1`) via `@ai-sdk/openai-compatible`. `AI_MODELS` in `src/infrastructure/config/config.ts` is the single source of truth for available models (`resolveAIModelKey`, `AI_MODEL_KEYS`, and `!ai model` usage strings derive from it automatically); `DEFAULT_AI_MODEL_KEY` is `"glm"` (`glm-5.3-flash`). Users switch via `!ai model <key|default>` (`!ai provider` kept as alias).
- **Gotcha**: `POST /api/send-message` normalizes bare E.164 numbers to `@s.whatsapp.net` and only accepts `@s.whatsapp.net`/`@lid`/`@g.us`/`@broadcast`/`@newsletter` suffixes; it is rate limited in-memory per IP (see `docs/SEND_MESSAGE_API.md`).
- **Runtime**: Production/Docker run `bun src/index.ts` directly (Bun `1.3.14`). There is no compile step and no `dist/`; `bun run typecheck` is `tsc --noEmit` only. Keep relative imports with `.js` extensions — Bun resolves them to `.ts`.
- **Sound stickers**: Baileys 7.4.0 natively supports `{ sticker, sound, isAnimated }` in `sock.sendMessage` (`wrapSoundSticker` wraps `stickerMessage` + `audioMessage` into `audioStickerMessage` field 134 and validates Ogg Opus / MP4 audio <= 1 MB and <= 30 s) as well as `{ stickerPack }` / `{ audioStickerPack }` (1–60 stickers, pack sound <= 256 KB & 10 s). `sendSoundSticker` delegates directly to native `sock.sendMessage` with no `proto.Message.encode` monkey-patch.
- **Baileys 7.4.0 interactive & fallback pattern**: Always send `replyButtons`, `list`, `interactive.form`, and `limitedTimeOffer` offer cards through `src/shared/utils/interactiveHelper.ts` so payloads stay within WhatsApp limits and fall back gracefully to plain text on client/transport errors. Interactive taps route through `src/app/handlers/interactiveRouter.ts` (`cmd:*` always enters `CommandHandler.handleCommand`; MCP approval and `dl:*` tokens are single-use and bound to `{ jid, userIds }`).
  - **Cross-chat Group → DM `form_message` replies**: WhatsApp Android delivers replies to group `form_message` bubbles privately to the bot DM with `contextInfo.stanzaId` and `contextInfo.remoteJid` pointing to the origin group, and may return option titles instead of IDs or wrap answers inside `params.response` / `body.text`. All 6 form callers register `messageId: sent?.key?.id` **after** `sendInteractiveForm`, `interactiveRouter` matches by `msg:<stanzaId>` first (then same-chat and cross-chat `user:<id>` fallbacks, keeping `msg:<id>` alive for group forms), and routes **all** group-originated form submissions back to `originJid` with a brief DM confirmation.
  - **`limitedTimeOffer` + `cta_copy` device patching**: Do NOT include `cta_copy` in `nativeFlow.buttons` when `limitedTimeOffer` is set; Baileys 7.4.0 wraps that combination in `documentWithCaptionMessage` on primary Android devices (`device === 0`), hiding it in 1:1 chats. Pass only `cta_url` (or `buttons: []` for copy-only) and let Baileys inject `cta_copy` for linked Web devices via `toLinkedDeviceOfferMessage`.
  - **Interactive 2-step cooldown bypass**: Lightweight menu/form openers (`isInteractiveMenuOpener`) and 2nd-step interactive continuations (`bypassCooldown: true` for forms, `dl:*`, `mcp:approve:*`, and session/list follow-ups) skip heavy command cooldowns so users aren't blocked right after opening a picker.
- **Native scheduled messages vs cron**: `scheduleNativeMessage`/`cancelNativeMessage` (`ScheduledMessageService.ts`) wrap Baileys `scheduledTimestamp` and `unscheduleMessage`. `ReminderService.getUpcoming` excludes `deliveryMode === "native"` to prevent double delivery, and cancellation gracefully reports socket restarts where `scheduledMessageCache` no longer holds the key.
- **Document `previewImage`**: Pass `previewImage` (and `pageCount` for PDFs) via `buildMediaMessageContent({ type: "document", ... })` so Baileys 7.4.0 generates rich chat-bubble thumbnails; `send_chat_media` validates `previewImageUrl` with SSRF checks and reuses image documents automatically.
- **Retry receipt safety & Baileys v7.2.0 session handling**: `BotClient.saveMessageToDb` and `ensureMessagesIndexes` key `messages` uniquely by `(remoteJid, id, fromMe)` (auto-dropping legacy `remoteJid_1_id_1`), `getMessage` filters by `key.fromMe` (`GHSA-mchp-4q3r-rw7m`), `recentMessageCache` is explicitly sized to `{ maxMessages: 512 }` (no TTL), `useMongoDBAuthState` implements `listIds`/`list`/`clear` and deletes null keys with `deleteOne` for `message-secret` cleanup, and `DisconnectReason.connectionReplaced` (`440`) halts auto-reconnect without wiping MongoDB credentials while `badSession` (`500`) reconnects with backoff.
- **Separate sticker audio**: The bot keeps the source message reference in a two-minute in-memory draft. It only consumes an audio reply from the same sender and chat that quotes the prompt, independently of game and PDF sessions.
- **Command discovery**: Built-in commands are TypeScript classes in `src/app/commands/` exposing `static commandInfo`, discovered at boot by `commandLoader` (`.ts`/`.js`, `.d.ts` and subdirectories skipped). Worker-only modules resolve from `src/` through `sourcePaths`. New command *behaviour* always ships as code.
- **Web command management**: `CommandRegistryService` merges code commands with Mongo overrides/custom commands; the `getCommandRegistry()` singleton is shared by `CommandHandler` and the HTTP API, so writes refresh the in-process cache synchronously while other replicas pick changes up within the 30 s cache TTL.
- **Custom commands are data, not code**: never execute code supplied from the web console. Custom commands are `{{placeholder}}` text templates validated at save time, and the console renders API strings with `textContent` (never `innerHTML`).
- **Command names**: lowercase, `^[a-z0-9][a-z0-9_-]{0,31}$`, immutable after creation; aliases (max 5) must be unique across all commands; core names (`games`, `help`, `stop`, `stats`) are reserved. Built-ins are tuned by overrides and restored with reset — never edited in place.
- **Command API errors**: `400` invalid JSON/validation (including rename attempts on strict PATCH), `404` unknown command, `409` name/alias collision or illegal delete/reset, `503` Mongo store unavailable (built-in commands keep working).
- **Gotcha (SVG rendering with sharp)**: Inside SVG `font-family="..."` attributes, always use single quotes around font names (see `SANS_FONT_STACK`/`MONO_FONT_STACK` in `svgHelper.ts`) so `librsvg`/`glib` XML parsing never fails on nested double quotes.
- **Native AI feature tools**: Data and visual generators (`ai_feature_tools.ts`) are registered directly in `AskAICommand` with `deferLoading: true` behind `tool_search` so `!ai` can answer earthquake/holiday/deals/stock queries or send QR/diagrams/code cards/brat stickers without routing through `execute_bot_command`.
- **MCP servers in `!ai`**: Add a server by adding an entry to `MCP_SERVERS`; its `resolveAccess` picks the token per sender and chat, or returns `null` to hide the server. Tools are named `<id>_<tool>` and deferred behind `tool_search`. Tokens are read from env at call time and never placed in `BotConfig` (which `/api/config` returns). PoseOS is served only in DMs and `POSE_WORKER_GROUP_JID`, never in other groups; inside `POSE_WORKER_GROUP_JID` and `POSE_ADMIN_JID` DMs, `isPrimary: true` prioritizes PoseOS first with a compact tool catalog, Pose-default routing guidance, and `tool_search` `maxResults: 8` so implicit operational requests resolve to PoseOS instead of unrelated tools.
- **MCP confirmations**: A tool call with `confirm: true` is not sent to the server until the same call (ignoring `reason`) is repeated in the user's next turn, so the model cannot approve a destructive action by itself.
- **Baileys media messages (`baileys.wiki/messaging/media-messages`)**: Use `buildMediaMessageContent` (`src/shared/utils/mediaHelper.ts`) and prefer `{ url: filePath | remoteUrl }` over `Buffer` whenever media lives on disk or at a remote URL so Baileys streams and encrypts without loading full files into RAM. Inline WhatsApp audio messages must be mono OGG/Opus (`prepareWhatsAppAudio` with `-c:a libopus -ac 1 -avoid_negative_ts make_zero`) sent with `mimetype: "audio/ogg; codecs=opus"` (never `audio/mp4`, never `fileName` or `caption`); GIFs must be sent as MP4 video with `gifPlayback: true`; `fileName` is only valid on `document` messages.

## Data Flow: "!help" Command
1.  **Ingestion**: `BotClient` receives message via `baileys` socket event.
2.  **Routing**: `CommandHandler` identifies the command and prefix.
3.  **Validation**: Permission and maintenance checks performed.
4.  **Execution**: `CommandHandler.handleHelpCommand` lists every entry from the shared command registry (`CommandRegistryService.listSync()`, overrides applied, disabled commands suffixed ` (nonaktif)`; core commands are listed separately from code).
5.  **Response**: `sock.sendMessage` dispatches response back to WhatsApp.

## Changelog
- **2026-04-28**: Initial map generated from full codebase scan (agent/initial-scan).
- **2026-04-28**: Added AI agent tools (filesystem, persistent memory) and integrated into AskAICommand.
- **2026-04-28**: Expanded agent tools with `exec_command` and `web_fetch` for full autonomy.
- **2026-06-12** [patch] (agent/9f57c17c-0398-4c84-ae1f-81ff772d93a7): Modified yt-dlp module and downloader command to parse and use -t mp4 preset option.
- **2026-06-12** [patch] (agent/9f57c17c-0398-4c84-ae1f-81ff772d93a7): Reversed TikTok user-agent behavior to default to yt-dlp native/default UA, and added --curl-ua flag for explicit curl UA.
- **2026-06-12** [patch] (agent/9f57c17c-0398-4c84-ae1f-81ff772d93a7): Added fallback mechanism to TTDL API with X-API-Key header from TTDL_API_KEY env for TikTok downloads.
- **2026-06-16** [minor] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Added DeepSeek provider (deepseek-flash) as VIP-only option in AI provider routing.
- **2026-06-16** [patch] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Merged `ai_agent_tools.ts` into `ai_tools.ts` for improved maintainability.
- **2026-06-16** [minor] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Added `web_extract` tool utilizing Tavily's Extract API for clean page content extraction.
- **2026-06-16** [minor] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Optimized agent execution capability, step counts (30/60), context turns (40), Auto-RAG database search, status cleanup, and research keyword expansion.
- **2026-06-16** [minor] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Added WhatsApp Formatting Critic, User Profile Memory Graph (MongoDB traits), and Specialized Multi-Agent Delegation (`delegate_task`).
- **2026-06-16** [patch] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Fixed WhatsApp formatter regex replacement order for list bullets and images to prevent formatting collision bugs.
- **2026-06-16** [patch] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Resolved `any` types in `DownloaderCommand.ts` fallback TikTok API response parser.
- **2026-06-16** [patch] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Fixed missing `deepseek` check in `UserPreferenceService.getAIProviderPreference` which caused fallback to openrouter.
- **2026-06-27** [minor] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Integrated Exa search and extract tools utilizing the exa-js SDK, with fallback mechanisms to Tavily API.
- **2026-06-27** [minor] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Made DeepSeek (deepseek-flash) the default provider for all users and removed the VIP restriction.
- **2026-06-27** [patch] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Fixed animated sticker transparent background glitch on WhatsApp Desktop/Web by changing pixel format to rgba.
- **2026-06-27** [minor] (agent/6b0e1efd-8c9d-4d88-97c0-16f329b7d8fe): Added auxiliary vision model pipeline in AskAICommand to process image inputs on text-only models (like DeepSeek).
- **2026-06-27** [patch] (agent/b4048922-83ae-4e2f-a6d8-c4636831e00c): Fixed database collection caching reconnect disconnects, progressive reconnection logout loop, implemented recursive wrapper message extraction, and integrated MongoDB-backed message store in BotClient.
- **2026-07-05** [patch] (agent/b4048922-83ae-4e2f-a6d8-c4636831e00c): Fixed sticker creation image format error by using safe TypedArray constructor instead of raw Buffer.buffer references.
- **2026-07-09** [patch] (agent/fd7a9281-1924-4aa3-b324-a8752de33779): Fixed MongoDB disconnection issues during WhatsApp reconnection by removing cached database/collection instances in all service classes and using dynamic getters.
- **2026-07-18** [patch] (agent/fd7a9281-1924-4aa3-b324-a8752de33779): Extended MongoDB lazy collection getter refactoring to remaining database services (AIConversationService, AIResponseService, SessionService) to prevent MongoNotConnectedError in all commands/AI pipeline.
- **2026-07-22** [patch] (agent/a30f8e9e-c934-4fe9-9cdd-1ee1b1271961): Separated AI step text from tool calling status log into distinct messages in AskAICommand and preserved working history status message after task completion.
- **2026-09-25** [minor] (agent/zed): Hardened `POST /api/send-message` with zod validation, safe JSON parsing, JID normalization/validation, per-IP rate limiting, request IDs, structured logging, and sanitized error responses.
- **2026-09-25** [patch] (agent/zed): Added `docs/SEND_MESSAGE_API.md` client integration guide for the send-message endpoint.
- **2026-10-24** [minor] (agent/zed): Added `tix` command (`TixCommand` + `TixService`) for TIX cinema listings, showtimes, theaters and catalog summaries via tix.razik.id.
- **2026-10-24** [patch] (agent/zed): TIX API now requires authentication; `TixService` sends `TIX_API_KEY` in the `x-api-key` header and reports missing/rejected keys with actionable messages.
- **2026-10-24** [patch] (agent/zed): Removed Qdrant knowledge-base tooling (Auto-RAG, `knowledge_search`/`upsert_knowledge` tools, `!ai kb` commands, `AIKnowledgeVectorService`, QDRANT_* env config) from the AI pipeline.
- **2026-10-24** [patch] (agent/zed): DeepSeek now handles image input natively; removed the auxiliary Google vision-description pipeline and added vision-aware routing (`requiresMultimodal`) that prefers a vision-capable provider and attaches image parts whenever the routed model supports them. Bumped `@ai-sdk/deepseek` to `^2.0.77`, the first 2.x release that forwards `image_url` parts.
- **2026-10-24** [minor] (agent/zed): Started the text RPG (M0): `rpg` command, engine-authored rules (dice/combat/items/movement), `rpg_runs` persistence, deterministic fallback narration, and unit tests. Design in `docs/TEXT_RPG_DESIGN.md`.
- **2026-10-24** [minor] (agent/zed): RPG M1 — AI narrator (`RpgNarratorService`, zod contracts, world bible with fallback), illustrated deterministic PNG map (`RpgMapRenderer` + `mapTheme`, cached) sent by `!rpg peta`, and DejaVu fonts in the runtime image.
- **2026-10-24** [minor] (agent/zed): RPG M2 — party mode: lobby/join/start, shared gold+inventory, 45s vote turns (early strict majority, lazy deadline), party combat with shared XP, owner migration, and party views. `!rpg peta` works for both modes.
- **2026-10-27** [patch] (agent/zed): Fixed animated stickers showing white blocks and a white square on WhatsApp Web. `stickerProcessor.addExif` now re-asserts the WebP `VP8X` alpha flag that `node-webpmux` dropped while re-muxing an animation (the alpha lives in the `ANMF` frames, not a top-level `ALPH` chunk), resets the `ANIM` background colour to transparent (`normalizeStickerWebp`), and `StickerCommand` sends `isAnimated` on sticker messages so WhatsApp Web uses the animated renderer. Added `tests/stickerProcessor.test.ts`.
- **2026-10-27** [minor] (agent/zed): Made `!ai` remember its own replies: `getAICompletion` now returns the texts actually delivered through `reply_message`/`send_message`/`send_media`, and `AskAICommand` stores them (and the group response) as the assistant turn.
- **2026-10-27** [minor] (agent/zed): Role-gated the dangerous AI tools (`exec_command`, `write_file`, `delete_file`, `list_files`, `read_file`, `update_memory`, `read_memory`) to admins only, with the shared prompt section now driven by `privileged` so non-admins are not told these tools exist.
- **2026-10-27** [minor] (agent/zed): `execute_bot_command` now returns the command's real outcome: `CommandHandler.executeCommandForAI` runs commands through a capturing socket proxy (`createCommandCapture`) and reports `Status` plus the chat messages/❌ errors the command produced, instead of assuming success whenever no exception was thrown. Added `tests/commandCapture.test.ts` and `tests/promptPrivileges.test.ts`.
- **2026-10-27** [minor] (agent/zed): Added admin group messaging: AI tools `list_groups`/`send_group_message` (admin-only, with dry-run preview and name/JID resolution via `GroupDirectory`) and the manual `announce` command (`announce list`, `announce <grup> | <pesan>`, JID target, or reply-to-message). Group lookups cache for 60s. Role checks now share `userRoles` helpers so LID/PN identities resolve consistently for commands and AI tools.
- **2026-10-27** [patch] (agent/zed): Fixed the release workflow failing at `oven-sh/setup-bun@v1` with HTTP 403 from `bun.sh/download`. It now uses `setup-bun@v2` with Bun pinned to `1.3.14` (v2 downloads the GitHub release asset and skips tag resolution), and the Docker builder pins the same Bun version for parity.
- **2026-11-11** [minor] (agent/runtime-migration): Production and Docker now execute the TypeScript entrypoint directly with Bun `1.3.14` (`bun src/index.ts`): no `tsc` build and no `dist/` in the image. Added runtime-agnostic built-in discovery (`commandLoader`) and worker source-path resolution (`sourcePaths`), made `tsconfig.json` non-emitting (`tsc --noEmit` is typecheck-only), rewrote the Dockerfile as a two-stage Bun image, and added a typecheck step to the release workflow.
- **2026-11-11** [minor] (agent/runtime-migration): Added Mongo-backed web command management: `CommandRegistryService` + `bot_commands` collection merge built-in code commands with admin overrides and data-only custom commands (`{{placeholder}}` response templates, 1–4096 chars), shared through a `getCommandRegistry()` singleton between the bot and the API (immediate in-process refresh, 30 s cross-replica TTL). Exposed six `/api/commands` routes and a Commands section in the `/admin` console, with Basic Auth, collision/template validation and no code execution from the UI. Added `docs/COMMANDS.md`.
- **2026-11-26** [minor] (agent/01a21754-4212-7f93-8b07-e2ad8360a330): Added `sticker --audio` to send animated WebP stickers with audio from the source video.
- **2026-11-26** [minor] (agent/01a21754-4212-7f93-8b07-e2ad8360a330): Extended `sticker --audio` to pair an image or an existing WebP sticker with a separate voice note or audio file.
- **2026-12-08** [minor] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Upgraded `baileys` from `v7.0.0-rc13` to `^7.1.1` (and `jimp` to `^1.6.1`), removed unused dependencies (`@gradio/client`, `mysql-baileys`, `qrcode-terminal`), hardened `BotClient` `getMessage`/`saveMessageToDb` with `fromMe` filtering (`GHSA-mchp-4q3r-rw7m`), replaced internal `baileys/lib/Utils/logger.js` import with a silent `SocketConfig["logger"]`, and replaced the undeclared `protobufjs/minimal.js` import in `tests/soundSticker.test.ts` with `proto.Message.decode`.
- **2026-12-08** [minor] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Migrated AI routing from Groq/Google/OpenRouter/DeepSeek SDKs to Sumopod OpenAI-compatible (`@ai-sdk/openai-compatible` v2, base URL `https://ai.sumopod.com/v1`) with `glm-5.3-flash` (default) and `deepseek-v4.1-flash-1214` (both multimodal), updated `!ai model` (with `!ai provider` alias), redacted `sumopodApiKey` in `/api/config`, and added `tests/aiProviderRouter.test.ts`.
- **2026-12-08** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Made `resolveAIModelKey`, `AskAICommand` `!ai model` help/usage text, and `tests/aiProviderRouter.test.ts` derive dynamically from `AI_MODELS` in `config.ts` so adding or removing models only requires editing `AI_MODELS`.
- **2026-12-08** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Added an immediate `"thinking..."` status message in `AskAICommand.getAICompletion` before `agent.generate()`, reusing `statusMsgKey` so tool calls edit it in place and keeping the status message after completion.
- **2026-12-08** [minor] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Upgraded `ai` from `6.0.150` to `^7.1.1` and `@ai-sdk/openai-compatible` from `^2.0.96` to `^3.0.100` (`LanguageModelV4`), migrating `stepCountIs` to `isStepCount` in `AskAgent.ts` and `system` to `instructions` in `RemindCommand.ts`, `RpgNarratorService.ts`, and `RpgWorldService.ts`.
- **2026-12-08** [minor] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Shipped full `!ai` chat UX overhaul (Priorities 1–3): direct streaming edit on quoted `"thinking..."` bubble, `composing` typing presence + `⏳`/`✅`/`❌`/`🎯` reactions, `experimental_createSteering` mid-turn steering + `!ai cancel`, reply-to-bot continuation (`aiReplyTracker`), chat-isolated 30-min sessions with background auto-summarization, `!ai --deep` / `--riset` strict research trigger, 90s/180s timeouts with 1x automatic fallback to default model (`glm-5.3-flash`) and categorized errors, text/code/PDF document reading (`unpdf` + `documentExtractor`), code-safe WhatsApp formatter with table conversion & `splitWhatsAppMessage`, and `toolSearch` + `deferLoading` on non-core tools.
- **2026-12-08** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Fixed `formatResponseForWhatsApp` converting WhatsApp single-asterisk `*bold*` into `_italic_`; single `*bold*` is now preserved idempotently alongside Markdown `**bold**` -> `*bold*`.
- **2026-12-09** [minor] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Implemented 16 new Pure-TS/Bun commands (`!qc`, `!brat`, `!qr`, `!palette`, `!code`, `!diagram`, `!gempa` + opt-in 5-min auto-alert scheduler, `!sauce`, `!diskon`, `!libur`, `!audiofx`, `!trim`, `!saham`, `!compare`, `!wordcloud`, `!tldr`), added `jsqr` & `highlight.js`, exposed 9 compatible features directly as deferred native AI tools in `AskAICommand` (`ai_feature_tools.ts`), added `{ remoteJid, createdAt }` index on `messages`, redacted optional `SAUCENAO_API_KEY` in `/api/config`, and added `tests/newFeatureCommands.test.ts`.
- **2026-12-09** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Redesigned all local SVG→PNG renderers in `FinanceService.ts` and `VisualRenderService.ts` away from generic dark-slate cards to a cohesive editorial print/studio system (archival `#F7F5F0` financial charts with right-aligned Y-axis & direct end-of-line labels, Pantone specimen palette card, restrained 4-tone ink word cloud, obsidian code plate on warm stone mat without purple gradients/traffic lights, unified single-path `!qc` bubbles, framed `!qr` card, and authentic manual-justified `!brat` layout).
- **2026-12-09** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Added center logo embedding (attached/quoted image + text) and configurable error correction (`--ec L|M|Q|H`, auto-defaulting to `H` with logos) to `!qr`, `VisualRenderService.generateQrPng`, and the `send_qr_code` native AI tool, verified via `jsqr` roundtrip decode test.
- **2026-12-09** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Fixed `!qc` displaying raw LIDs for quoted senders by adding `pushNameStore.ts`, persisting `pushName` in `BotClient.saveMessageToDb`, caching `contacts.upsert`/`contacts.update` notify names across PN/LID, and resolving display names in `QuoteChatCommand` (pushName -> MongoDB -> groupMetadata -> phoneNumber -> LID).
- **2026-12-09** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Added `font-noto-emoji` + `fc-cache -f` to `Dockerfile` and `'Noto Color Emoji'` fallback to `svgHelper.ts` font stacks so emojis render cleanly in `!qc`, `!brat`, and other SVG→PNG outputs on Alpine Docker.
- **2026-12-09** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Fixed transparent `!diagram` PNGs turning black in WhatsApp by flattening onto solid white by default (`finalizeDiagramPng`), and added `--nobg`/`--transparent` and `--doc`/`--file` options to both `DiagramCommand` and the `send_diagram` native AI tool.
- **2026-12-09** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Fixed `!brat` word spacing collision on wide glyphs (`m`/`w`) using per-character width estimation with a guaranteed inter-word gap, and replaced `ffmpeg concat` in `renderBratAnimatedSticker` with direct `node-webpmux` frame muxing for exact frame counts and exact ms delays (`420ms` + `1600ms` final frame, eliminating the duplicate 40ms tail frame).
- **2026-12-09** [minor] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Redesigned the `/admin` web console into a focused editorial operations shell (`adminConsolePage/Body/Styles/Script` + `adminConsoleCommands*`) with a collapsible left navigation rail + mobile drawer, hash-synced single-view workspace tabs, slide-over command editor drawer (`Escape`/backdrop close), tactile toggle switches, Light/Dark theme persistence, and floating toast notifications while keeping all existing API routes, `textContent`-only safety, and 34/34 `adminConsole.test.ts` assertions passing.
- **2026-12-09** [patch] (agent/fc0efc2e-0adf-49b4-978b-faf1da2f1e6e): Fixed 3 high-priority API reliability & memory bugs in `src/api.ts` and `src/index.ts`: replaced full-file RAM buffering on `/downloads/:token` with true Web stream + HTTP Range + filename sanitization, fixed `/api/qr/stream` SSE connection leak + added 15s keep-alive and `X-Accel-Buffering: no` (and removed wildcard CORS on protected SSE), and refactored `src/api.ts` into side-effect-free `createApiApp()` / `startApiServer()` with unit tests in `tests/apiServer.test.ts`.
- **2026-12-09** [minor] (agent/73f596cb-3789-416b-9f42-1b3e8680fd89): Upgraded `baileys` to `^7.2.0`, added streaming `listIds`/`list`/`clear` and `deleteOne` null-key deletion to MongoDB auth store (`src/infrastructure/config/auth.ts`), migrated `messages` unique index and upsert filter to `(remoteJid, id, fromMe)`, handled `DisconnectReason.connectionReplaced` (440) without wiping creds, configured `recentMessageCache: { maxMessages: 512 }` in `BotClient.ts`, and added `tests/baileysUpgrade.test.ts`.
- **2026-12-09** [minor] (agent/73f596cb-3789-416b-9f42-1b3e8680fd89): Added incoming call auto-reject listener (`src/app/handlers/callAutoReject.ts` wired into `BotClient.ts` `"call"` event) that declines live call offers, skips offline replays, silently declines group calls, deduplicates call IDs, sends a polite rate-limited reply to 1:1 callers, and is verified by `tests/callAutoReject.test.ts`.
- **2026-12-09** [minor] (agent/ff5d6160-3f55-4e19-92e1-b4f20720d2ef): Aligned outbound media sending across commands and AI tools with official Baileys `messaging/media-messages` docs: added `buildMediaMessageContent` (`mediaHelper.ts`) and `prepareWhatsAppAudio` / `convertVideoFileToAudioFile` (`ffmpeg.ts`, using `-c:a libopus -ac 1 -avoid_negative_ts make_zero` and `audio/ogg; codecs=opus`), switched file/remote uploads in `DownloaderCommand`, `YTSearchCommand`, `CobaltCommand`, `AudioFxCommand`, `TrimCommand`, `VideoToAudioCommand`, and `send_chat_media` to `{ url }` streaming, added `gifPlayback: true` for Cobalt GIFs, exposed `gifPlayback`/`ptv`/`ptt`/`viewOnce`/`sticker` on `send_media`, removed invalid `fileName`/`caption` fields on non-document/audio payloads, and added `tests/mediaMessages.test.ts`.
- **2026-12-18** [minor] (agent/aafc8864-8983-487b-955b-9324085479e0): Upgraded `baileys` from `7.2.1` to `7.2.3`, migrated `sendSoundSticker` (`src/shared/utils/soundSticker.ts`) from the `proto.Message.encode` monkey-patch to Baileys' native `{ sticker, sound, isAnimated }` API, removed `installSoundStickerEncoder` from `BotClient.ts`, and updated `tests/soundSticker.test.ts`.
- **2026-12-24** [minor] (agent/d5d2f838-8c2b-4c08-924d-b256e99ac635): Added MCP support to `!ai` (`src/infrastructure/mcp/`, `@ai-sdk/mcp`) and connected PoseOS with read-only access for worker group members and full access for the Pose admin, verified by `tests/mcpTools.test.ts`.
- **2027-01-02** [minor] (agent/bcdfffd8-1a52-4a36-aad7-fc5e6696f24e): Upgraded `baileys` from `7.2.3` to `7.4.0` (with `ws@8.23.4`) and implemented features A–G: native sticker/sound packs (`StickerPackCommand`, `stickerPackSessions`), interactive `replyButtons`/`list`/`form` & 1-tap MCP confirmations (`interactiveHelper`, `interactiveRouter`, `RpgCommand`, `RockPaperScissorsGame`, `CommandHandler` `!help`, `AskAICommand`, `RemindCommand`, `TixCommand`), document `previewImage`/`pageCount` (`PdfCommand`, `DiagramCommand`, `ai_feature_tools`, `ai_tools`), offer cards (`DiskonCommand`, `FreeGamesFormatter`, `FreeGamesCommand`, `scheduler`), `requestLocation` distance/nearby lookup (`geoHelper`, `locationReplies`, `GempaCommand`, `TixCommand`), native scheduled messages (`ScheduledMessageService`, `AnnounceCommand`, `RemindCommand`, `ReminderService`), and dynamic polls (`PollCommand`, `commandCapture`), with 6 new test files and `baileysUpgrade.test.ts` version checks.
- **2027-01-02** [patch] (agent/bcdfffd8-1a52-4a36-aad7-fc5e6696f24e): Prioritized PoseOS MCP as the primary workspace inside `POSE_WORKER_GROUP_JID` and `POSE_ADMIN_JID` DMs (`isPosePrimaryChat`, compact `pose_*` tool catalog, primary-first ordering, workspace routing directive, and `tool_search` `maxResults: 8` in `AskAICommand`), with new tests in `tests/mcpTools.test.ts`.
- **2027-01-02** [patch] (agent/bcdfffd8-1a52-4a36-aad7-fc5e6696f24e): Fixed CheapShark HTTP 400 (`Missing or generic User-Agent header`) in `GameDealsService.ts` by sending descriptive `GAME_DEALS_USER_AGENT` and `Accept: application/json` headers on `/stores`, `/deals`, and USD/IDR rate requests.
- **2027-01-02** [minor] (agent/bcdfffd8-1a52-4a36-aad7-fc5e6696f24e): Expanded interactive UI (`replyButtons` with image-header support, `list`, `form`, and `offerCard`) across `!downloader` (`form`, `pick`, oversized download offer card), `!ytsearch` (video/audio list menu), `!audiofx` (9-preset list picker with pending media reference cache), `!pdf` (session buttons), `!saham` (chart range switcher buttons), `!hangman` (join/status/leave/stop buttons), `!cekresi` & `!kurs` (interactive forms), and `!help <cmd>` (`HELP_QUICK_ACTIONS` quick-run buttons), verified by `tests/interactiveCommandsBatch2.test.ts`.
- **2027-01-02** [patch] (agent/bcdfffd8-1a52-4a36-aad7-fc5e6696f24e): Hardened all interactive command flows for real WhatsApp Android/iOS/Web behavior: fixed cross-chat Group→DM and multi-member `form_message` routing (`messageId` registration after sending in all 6 form callers, `msg:`/`user:` lookup, `inferFormKindFromAnswers`, `quotedRemoteJid` extraction, `params.response` + `body.text` fallback parsing, option-title normalization, and `rpg_setup` party routing back to origin group), fixed `sendOfferCard` omitting `cta_copy` alongside `limitedTimeOffer` so primary Android phones stay unwrapped while Web gets `cta_copy`, added `isInteractiveMenuOpener` and `bypassCooldown` + `cmd:` duplicate-tap debounce, switched `AudioFxCommand` to non-destructive `getPendingAudioSource` + `normalizeMessageContent`, added 10-min chat-level `YTSearchCommand` fallback cache, and added Group→DM fallback to `locationReplies`.
- **2027-01-02** [patch] (agent/bcdfffd8-1a52-4a36-aad7-fc5e6696f24e): Extended `!ai`, subagent, document-reading, web-reading, and MCP timeouts with an activity-aware watchdog (`createActivityTimeout` in `AskAICommand.ts`, env-overridable via `AI_NORMAL_TIMEOUT_MS`/`AI_DEEP_RESEARCH_TIMEOUT_MS`/`AI_IDLE_TIMEOUT_MS`/`AI_DOCUMENT_READ_TIMEOUT_MS`/`MCP_CONNECT_TIMEOUT_MS`/`MCP_CALL_TIMEOUT_MS`): normal 7m/40 steps, deep research 10m/75 steps, idle 3m reset on stream/step/tool activity, document reading 5m, subagent 30 steps with propagated `abortSignal`, MCP connect 15s / call 90s / retire delay 12m, and `extractWebArticle` default timeout 30s; added watchdog tests in `tests/AskAICommand.test.ts`.
- **2027-01-02** [patch] (agent/bcdfffd8-1a52-4a36-aad7-fc5e6696f24e): Routed all group-originated interactive form submissions delivered via DM back to `originJid` (the group) with a brief DM confirmation in `interactiveRouter.ts`, updating `tests/interactiveFeatures.test.ts`.
