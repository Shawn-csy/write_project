import { fetchApi } from "./client";

export interface ManagementEvent {
  id: string;
  createdAt: number;
  actorId: string;
  role: "admin" | "read" | "review" | "publish" | "approver";
  source: "studio" | "mcp";
  action: string;
  targetType: string;
  targetId: string;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
}

export function getManagementAudit(source: string, targetType: string, offset: number, limit: number) {
  const params = new URLSearchParams({ offset: String(offset), limit: String(limit) });
  if (source) params.set("source", source);
  if (targetType) params.set("targetType", targetType);
  return fetchApi(`/admin/management-audit?${params}`, { noCache: true }) as Promise<{
    total: number;
    items: ManagementEvent[];
  }>;
}
