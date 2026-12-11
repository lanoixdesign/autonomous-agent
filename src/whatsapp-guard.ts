/**
 * Guard rails for the optional `whatsapp-recap` skill (read-only WhatsApp recaps through the local CLI `agent-whatsapp`,
 * npm package @agentcomms/whatsapp).
 *
 * What the CLI itself does: `add`, `allow`, `deny`, `clear`, `remove` and `mcp install` refuse "an agent", but it only
 * recognises a few known coding agents by environment variable (CLAUDECODE, CURSOR_AGENT, CODEX_HOME, GEMINI_CLI…) —
 * its own source calls that "a speed bump, never a security boundary". This app sets none of them, so the harness has
 * to enforce the rule itself:
 *   - only the read-only subcommands below may run, ever (hard deny for everything else, whatever permissions.yaml says);
 *   - in the sandbox, only those subcommands of `agent-whatsapp` are added to the command allowlist;
 *   - reading chats needs at least one chat on the user's allow list (see `allowListRefusal`).
 * Like the rest of the shell checks, this is a seatbelt, not a sandbox: code running as the user can always do more.
 */

/** Subcommands an agent may run: they only read the local index (`sync` copies WhatsApp's store into it). */
export const WHATSAPP_READ_SUBCOMMANDS = ['sync', 'status', 'chats', 'read', 'search'] as const;
/** The account the skill uses unless `status` shows another one. */
export const DEFAULT_ACCOUNT = 'personal/whatsapp';

export function missingAccountRefusal(account: string): string {
  return (
    `REFUSÉ : il manque « --account ${account} ». sync, chats, read et search exigent le compte : relance la même commande avec --account ${account}. ` +
    `/ REFUSED: missing --account ${account}; run the same read-only command again with --account ${account}.`
  );
}

/** Subcommands that need an allow list first (they show message content or chat names). */
const NEEDS_ALLOW_LIST = new Set(['chats', 'read', 'search']);
/** Harmless extras outside the sandbox: help and version. */
const HARMLESS = new Set(['help', '--help', '-h', '--version', '-v']);
/** Global flags that change nothing about what is allowed. */
const NEUTRAL_FLAGS = new Set(['--json', '--no-color']);
/**
 * Read-only options the five read subcommands may take. Anything else starting with "-" is refused, so a new option of
 * a future version cannot widen what the assistant sees or where it reads from.
 */
const ALLOWED_READ_FLAGS = new Set(['--account', '--json', '--no-color', '--no-check', '--kind', '--limit', '--before', '--chat', '--sender']);
/** Where the value of `--account` sits in a command: separated (`--account X`) or joined (`--account=X`). */
const ACCOUNT_RE = /^[A-Za-z0-9._-]{1,64}\/whatsapp$/;
/** Flags that would point the CLI at another configuration or open a draft: never for an agent. */
const FORBIDDEN_FLAGS = ['--config-dir', '--state-dir', '--data-dir', '--secrets-dir', '--downloads-dir', '--open', '--source'];

const PROGRAM_RE = /(^|[\\/])agent-whatsapp(\.cmd|\.exe|\.mjs)?$/i;
const CORE_RE = /(^|[\\/])agentcomms(\.cmd|\.exe)?$/i;
const PACKAGE_RE = /@agentcomms\/(whatsapp|core)(@[^\s/]*)?$|agentcomms[\\/](whatsapp|core)[\\/]dist[\\/]cli\.mjs$/i;

/** Splits a command line into words, treating quotes, brackets and separators as spaces (conservative on purpose). */
export function whatsappTokens(cmd: string): string[] {
  return cmd
    .replace(/["'`(){}[\];|&<>$\n\r]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function isProgram(tok: string): boolean {
  return PROGRAM_RE.test(tok) || PACKAGE_RE.test(tok);
}

function refusal(reason: string): string {
  return (
    `REFUSÉ : ${reason} Seules les commandes de lecture « agent-whatsapp ${WHATSAPP_READ_SUBCOMMANDS.join(' / ')} » sont permises à l'assistant. ` +
    `Les autres (add, allow, deny, clear, remove, draft, approve, mcp) sont réservées à l'utilisateur (Réglages → WhatsApp, ou son propre terminal). ` +
    `/ REFUSED: ${reason} Only the read-only commands agent-whatsapp ${WHATSAPP_READ_SUBCOMMANDS.join('/')} are allowed for the assistant; ` +
    `the others are the user's own (Settings → WhatsApp, or their own terminal). Do not retry in another form.`
  );
}

/** One call of the WhatsApp CLI found in a command line: the program word and the words after it. */
function invocations(tokens: string[]): Array<{ index: number; program: string; args: string[] }> {
  const out: Array<{ index: number; program: string; args: string[] }> = [];
  tokens.forEach((tok, index) => {
    if (isProgram(tok) || CORE_RE.test(tok)) out.push({ index, program: tok, args: tokens.slice(index + 1) });
  });
  return out;
}

/**
 * Null when the command may run, else a refusal message (FR + EN). Every mention of the WhatsApp CLI in the line is
 * checked, wherever it sits (`bash -c '…'`, `npx -y @agentcomms/whatsapp …`, a path to cli.mjs).
 */
/** The Settings → WhatsApp routes: clicked by the person in the page, never called by the assistant. */
const SCREEN_ROUTE_RE = /\/whatsapp\/(chats|allow|deny|reset|open|cli-path|replies|status)\b/i;
/** Links that put a message in WhatsApp's compose box: only the person opens them, with the buttons of the page. */
const COMPOSE_LINK_RE = /whatsapp:\/\/|\bwa\.me\/|api\.whatsapp\.com\/send|web\.whatsapp\.com\/send/i;

export function whatsappViolation(cmd: string): string | null {
  if (SCREEN_ROUTE_RE.test(cmd)) {
    return refusal("les réglages WhatsApp de l'application (autoriser, retirer, ouvrir WhatsApp) se font à la main dans Réglages → WhatsApp.");
  }
  if (COMPOSE_LINK_RE.test(cmd)) {
    return refusal("l'assistant n'ouvre pas WhatsApp et ne prépare pas d'envoi : la personne utilise les boutons de Réglages → WhatsApp.");
  }
  const tokens = whatsappTokens(cmd);
  for (const inv of invocations(tokens)) {
    if (CORE_RE.test(inv.program) || /@agentcomms\/core/i.test(inv.program)) {
      return refusal("l'outil « agentcomms » (réglages, secrets, approbations) n'est pas pour l'assistant.");
    }
    for (const a of inv.args) {
      const flag = a.split('=')[0];
      if (FORBIDDEN_FLAGS.includes(flag)) return refusal(`l'option ${flag} n'est pas permise.`);
    }
    let rest = inv.args;
    while (rest.length && NEUTRAL_FLAGS.has(rest[0])) rest = rest.slice(1);
    if (!rest.length) continue; // bare program: prints help
    const sub = rest[0];
    if ((WHATSAPP_READ_SUBCOMMANDS as readonly string[]).includes(sub)) {
      const args = rest.slice(1);
      let bad: string | null = null;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (!a.startsWith('-')) continue;
        const flag = a.split('=')[0];
        if (!ALLOWED_READ_FLAGS.has(flag)) bad = `l'option ${flag} n'est pas une option de lecture connue.`;
        if (flag === '--account') {
          const value = a.includes('=') ? a.slice(a.indexOf('=') + 1) : args[i + 1];
          if (!value || !ACCOUNT_RE.test(value)) bad = "le compte doit être écrit comme « personal/whatsapp ».";
        }
      }
      if (bad) return refusal(bad);
      continue;
    }
    if (HARMLESS.has(sub)) continue;
    return refusal(`la sous-commande « ${sub} » n'est pas une lecture.`);
  }
  return null;
}

/**
 * True when the command is exactly `agent-whatsapp <read-only subcommand> …` (no path, no npx, no chaining): the only
 * form the sandbox lets through in addition to its own allowlist.
 */
export function isSandboxWhatsappRead(cmd: string): boolean {
  const trimmed = cmd.trim();
  if (/[;|&<>`$()\n\r]/.test(trimmed)) return false;
  const words = trimmed.split(/\s+/);
  if (words[0] !== 'agent-whatsapp') return false;
  let i = 1;
  while (i < words.length && NEUTRAL_FLAGS.has(words[i])) i += 1;
  if (!(WHATSAPP_READ_SUBCOMMANDS as readonly string[]).includes(words[i] || '')) return false;
  return whatsappViolation(trimmed) === null;
}

/**
 * What to run before a command that shows chats: `<program> status --no-check --account X`, or null. The account is
 * the one named by the command; without one, the skill's default `personal/whatsapp`. The plain text status is used
 * (its "lists   N allowed, M denied" line is the format seen on a real Mac).
 */
export function allowListPreflight(cmd: string): { statusCommand: string; account: string; missingAccount: boolean } | null {
  const tokens = whatsappTokens(cmd);
  for (const inv of invocations(tokens)) {
    if (CORE_RE.test(inv.program)) continue;
    let rest = inv.args;
    while (rest.length && NEUTRAL_FLAGS.has(rest[0])) rest = rest.slice(1);
    if (!rest.length || !NEEDS_ALLOW_LIST.has(rest[0])) continue;
    const at = inv.args.findIndex((a) => a === '--account' || a.startsWith('--account='));
    let account: string | null = null;
    if (at !== -1) {
      const flag = inv.args[at];
      account = flag.includes('=') ? flag.slice(flag.indexOf('=') + 1) : inv.args[at + 1] || null;
    }
    const program = /\.mjs$/i.test(inv.program) ? `node ${inv.program}` : PROGRAM_RE.test(inv.program) ? inv.program : `npx -y ${inv.program}`;
    const missingAccount = account === null;
    const acct = account && ACCOUNT_RE.test(account) ? account : DEFAULT_ACCOUNT;
    return { statusCommand: `${program} status --no-check --account ${acct}`, account: acct, missingAccount };
  }
  return null;
}

/** Accounts and their allow-list size, read from either status format (plain text or JSON). Null if unreadable. */
export function parseStatusAccounts(statusOut: string): Array<{ account: string; allow: number }> | null {
  const text = statusOut.replace(/\u001b\[[0-9;]*m/g, '').replace(/\r/g, '').trim();
  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text);
      const accounts: any[] = Array.isArray(data?.data?.accounts) ? data.data.accounts : [];
      return accounts.map((a) => ({ account: String(a?.account || ''), allow: Number(a?.chatLists?.allow ?? 0) }));
    } catch {
      return null;
    }
  }
  // Plain text, as seen on a real Mac (0.37.0):
  //   personal/whatsapp
  //     store   /Users/…/ChatStorage.sqlite
  //     access  readable
  //     lists   1 allowed, 0 denied
  //     index   16 chats, … · synced 2026-…
  const out: Array<{ account: string; allow: number }> = [];
  let current: { account: string; allow: number } | null = null;
  for (const line of text.split('\n')) {
    const head = /^(\S+)\s*$/.exec(line);
    if (head && ACCOUNT_RE.test(head[1])) {
      current = { account: head[1], allow: NaN };
      out.push(current);
      continue;
    }
    const lists = /^\s+lists\s+(\d+)\s+allowed,\s+(\d+)\s+denied\s*$/.exec(line);
    if (lists && current) current.allow = Number(lists[1]);
    // With no list at all, 0.37.0 prints no "lists" line; the account block is then complete once "index" is shown.
    if (current && /^\s+index\s+/.test(line) && Number.isNaN(current.allow)) current.allow = 0;
  }
  if (!out.length && /no WhatsApp account|none yet|setup/i.test(text)) return [];
  return out.length ? out : null;
}

/**
 * Null when at least one chat is on the allow list of the targeted account, else a message (FR + EN) telling the
 * user what to do. `statusOut` is the stdout of `agent-whatsapp status --no-check --account X` (text or JSON). Fails closed.
 */
export function allowListRefusal(statusOut: string, account: string | null): string | null {
  const parsed = parseStatusAccounts(statusOut);
  if (parsed === null) {
    return (
      "REFUSÉ : je n'ai pas pu vérifier la liste des groupes autorisés (réponse illisible de agent-whatsapp status). " +
      "Demande à l'utilisateur de lancer « agent-whatsapp status » dans son terminal. / REFUSED: could not verify the allow list."
    );
  }
  const accounts = parsed;
  const targets = account ? accounts.filter((a) => a.account === account) : accounts;
  if (!targets.length) {
    return (
      "REFUSÉ : aucun compte WhatsApp n'est configuré. L'utilisateur doit d'abord lancer dans son terminal : " +
      "agent-whatsapp add personal/whatsapp, puis agent-whatsapp sync --account personal/whatsapp. " +
      "/ REFUSED: no WhatsApp account is set up; the user must run add and sync in their own terminal first."
    );
  }
  for (const t of targets) {
    const allowed = t.allow;
    if (!(allowed > 0)) {
      const name = t?.account || 'personal/whatsapp';
      return (
        `REFUSÉ : aucun groupe n'est autorisé pour « ${name} » : sans liste « allow », tous les chats seraient visibles. ` +
        `Ne lis rien. Demande à l'utilisateur de choisir lui-même, dans son terminal : ` +
        `agent-whatsapp chats --account ${name} --kind group, puis agent-whatsapp allow <identifiant-du-groupe> --account ${name}, ` +
        `puis agent-whatsapp sync --account ${name}. ` +
        `/ REFUSED: no chat is on the allow list for ${name}, so every chat would be visible. Read nothing; ` +
        `ask the user to run allow for one group in their own terminal, then sync.`
      );
    }
  }
  return null;
}
