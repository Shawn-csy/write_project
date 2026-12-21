import { fetchApi } from "./client";

export type Role = "read" | "review" | "publish" | "approver";
export interface Agent {
  id: string;
  name: string;
  ownerId: string;
  enabled: boolean;
  environment: boolean;
  revision: number;
  role: Role;
  maxRole: Role;
}
export interface Proposal {
  id: string;
  agentId: string;
  agentName: string;
  role: Role;
  operation: string;
  arguments: { payload: Record<string, unknown>; [key: string]: unknown };
  current: Record<string, unknown>;
  createdAt: number;
  expiresAt: number;
  status: "pending" | "executed" | "expired" | "rejected" | "invalidated";
  decidedAt?: number;
  decidedBy?: string;
  reason: string;
}
type AgentResponse = { agent: Agent; token: string | null };

const write = <T,>(path: string, value: unknown, method = "POST") =>
  fetchApi<T>(path, { method, body: JSON.stringify(value), noCache: true }, 0);

export const listAgents = () => fetchApi<Agent[]>("/admin/agents", { noCache: true });
export const createAgent = (name: string, role: Role) => write<AgentResponse>("/admin/agents", { name, role });
export const updateAgent = (agent: Agent, role: Role, enabled: boolean, rotate: boolean) =>
  write<AgentResponse>(`/admin/agents/${encodeURIComponent(agent.id)}`, { revision: agent.revision, role, enabled, rotate }, "PATCH");
export const listProposals = (history = false, offset = 0, limit = 20) =>
  fetchApi<{ total: number; items: Proposal[] }>(
    `/admin/agent-approvals?history=${history}&offset=${offset}&limit=${limit}`, { noCache: true });
export const decideProposal = (id: string, decision: "approve" | "reject", reason: string) =>
  write(`/admin/agent-approvals/${encodeURIComponent(id)}/decision`, { decision, reason });
