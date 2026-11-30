/** Access control for the Telegram bot bridge. */

export const TG_WAIT_REPLY =
  "En attente d'autorisation sur l'ordinateur / Waiting for approval on the computer";
export const TG_DENY_REPLY = 'Accès refusé / Access denied';
export const TG_NOTICE_INTERVAL_MS = 10 * 60 * 1000;

export type TelegramPerson = {
  id: string;
  name: string;
  username: string;
  chat_id: string;
  first_seen: string;
};

export type TelegramGate =
  | { action: 'allow' }
  | { action: 'wait'; setPending: boolean; reply: string | null }
  | { action: 'deny'; reply: string | null };

export function personFromTelegram(msg: any, now = new Date()): TelegramPerson | null {
  const rawId = msg?.from?.id;
  if (rawId === undefined || rawId === null || rawId === '') return null;
  const chatId = msg?.chat?.id !== undefined && msg?.chat?.id !== null ? String(msg.chat.id) : '';
  const first = String(msg.from?.first_name || '').trim();
  const last = String(msg.from?.last_name || '').trim();
  const username = String(msg.from?.username || '').trim();
  const name = [first, last].filter(Boolean).join(' ') || username || String(rawId);
  return {
    id: String(rawId),
    name,
    username,
    chat_id: chatId,
    first_seen: now.toISOString(),
  };
}

function asPerson(raw: any): TelegramPerson | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = String(raw.id || '').trim();
  if (!id) return null;
  return {
    id,
    name: String(raw.name || id),
    username: String(raw.username || ''),
    chat_id: String(raw.chat_id || ''),
    first_seen: String(raw.first_seen || ''),
  };
}

export function parseAllowed(raw: string | null): TelegramPerson[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.map(asPerson).filter((p): p is TelegramPerson => Boolean(p));
  } catch {
    return [];
  }
}

export function parsePending(raw: string | null): TelegramPerson | null {
  if (!raw) return null;
  try {
    return asPerson(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function decideTelegramAccess(args: {
  fromId: string;
  allowedIds: string[];
  pendingId: string | null;
  now: number;
  lastNoticeAt: number | null;
  intervalMs?: number;
}): TelegramGate {
  const fromId = String(args.fromId || '');
  if (!fromId) return { action: 'deny', reply: null };
  if (args.allowedIds.includes(fromId)) return { action: 'allow' };

  const interval = args.intervalMs ?? TG_NOTICE_INTERVAL_MS;
  const canNotice = args.lastNoticeAt == null || args.now - args.lastNoticeAt >= interval;

  if (args.allowedIds.length === 0 && !args.pendingId) {
    return { action: 'wait', setPending: true, reply: TG_WAIT_REPLY };
  }
  if (args.allowedIds.length === 0 && args.pendingId === fromId) {
    return { action: 'wait', setPending: false, reply: canNotice ? TG_WAIT_REPLY : null };
  }
  return { action: 'deny', reply: canNotice ? TG_DENY_REPLY : null };
}
