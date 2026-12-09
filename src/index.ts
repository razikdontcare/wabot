import { config } from 'dotenv';
import { BotClient } from './app/client/BotClient.js';
import { startApiServer } from './api.js';

config();

const bot = new BotClient();

// Store bot client globally before starting the API server
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).__botClient = bot;

startApiServer();

bot.start().catch(console.error);
