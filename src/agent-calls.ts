/** Inter-agent calls and create-agent proposals (pure helpers + a small queue). */

export const ASK_AGENT_MAX_DEPTH = 2;
export const CREATE_AGENT_TIMEOUT_SEC = 600;

export type AskAgentDecision =
  | { ok: true }
  | { ok: false; reason: 'cycle' | 'depth' | 'self' | 'missing' };

export type AgentProposalStatus = 'pending' | 'approved' | 'denied' | 'expired' | 'cancelled';

export type AgentProposal = {
  id: string;
  taskId: string;
  name: string;
  role: string;
  tools: string[] | null;
  created: string;
  status: AgentProposalStatus;
  decided?: string;
  /** Filled when the user confirms, including any edits made in the form. */
  accepted?: { id: string; name: string; role: string; tools: string[] | null };
};

export function canAskAgent(
  chain: string[],
  fromId: string,
  targetId: string,
  maxDepth = ASK_AGENT_MAX_DEPTH
): AskAgentDecision {
  const from = String(fromId || '').trim();
  const target = String(targetId || '').trim();
  if (!target) return { ok: false, reason: 'missing' };
  if (target === from) return { ok: false, reason: 'self' };
  const stack = chain.map((id) => String(id || '').trim()).filter(Boolean);
  if (stack.includes(target)) return { ok: false, reason: 'cycle' };
  // hops already made = agents already on the stack beyond the origin
  const hopsMade = Math.max(0, stack.length - 1);
  if (hopsMade >= maxDepth) return { ok: false, reason: 'depth' };
  return { ok: true };
}

export function findAgentByRef<T extends { id: string; name: string }>(
  list: T[],
  ref: string
): T | null {
  const raw = String(ref || '').trim();
  if (!raw) return null;
  const exact = list.find((a) => a.id === raw);
  if (exact) return exact;
  const lower = raw.toLowerCase();
  const named = list.filter((a) => a.name.toLowerCase() === lower);
  if (named.length === 1) return named[0];
  return named[0] || null;
}

export function publicProposal(p: AgentProposal | null): Omit<AgentProposal, 'accepted'> | null {
  if (!p || p.status !== 'pending') return null;
  return {
    id: p.id,
    taskId: p.taskId,
    name: p.name,
    role: p.role,
    tools: p.tools,
    created: p.created,
    status: p.status,
  };
}
