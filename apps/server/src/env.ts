declare const __SERVER_VERSION__: string | undefined;
declare const __SERVER_HASH__: string | undefined;

export const SERVER_VERSION =
  typeof __SERVER_VERSION__ !== 'undefined' ? __SERVER_VERSION__ : 'dev';
export const SERVER_HASH =
  typeof __SERVER_HASH__ !== 'undefined' ? __SERVER_HASH__ : 'dev';

export interface Env {
  OWNER_DO: DurableObjectNamespace;
  DISCORD_WEBHOOK_URL?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  BOOTSTRAP_TOKEN_HASH?: string;
}
