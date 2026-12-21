import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentCenter } from "./AgentCenter";
import { listAgents, createAgent, updateAgent, decideProposal, listProposals, type Agent, type Proposal } from "../../lib/api/agents";

vi.mock("../../lib/api/agents", () => ({
  listAgents: vi.fn(), createAgent: vi.fn(), updateAgent: vi.fn(), decideProposal: vi.fn(), listProposals: vi.fn(),
}));

const agent: Agent = { name: "整理助理", id: "a", enabled: true, role: "read", maxRole: "publish", ownerId: "admin", environment: false, revision: 1 };
const item: Proposal = {
  id: "q", agentId: "a", agentName: "整理助理", role: "publish", status: "pending",
  operation: "review", arguments: { payload: { queue: "profile", itemId: "p", changes: { status: "approved", acceptedFields: ["bio"] } } },
  current: { personaName: "測試", bio: "自我介紹" }, createdAt: Date.now(), expiresAt: Date.now() + 86400000, reason: "",
};
beforeEach(() => {
  vi.mocked(listProposals).mockResolvedValue({ total: 1, items: [item] });
  vi.mocked(listAgents).mockResolvedValue([agent]);
});
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("displays proposal details and requires a separate action to approve", async () => {
  render(<AgentCenter />);
  fireEvent.click(await screen.findByText("個人頁面 · 核准"));
  expect(screen.getByText("自我介紹")).toBeTruthy();
  expect(screen.getByText("採用欄位")).toBeTruthy();
  expect(decideProposal).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("核准並執行"));
  await waitFor(() => expect(decideProposal).toHaveBeenCalledWith("q", "approve", ""));
  expect(await screen.findByText("已核准並執行。")).toBeTruthy();
});

it("sends a rejection reason and leaves the dialog open on stale decisions", async () => {
  vi.mocked(decideProposal).mockRejectedValueOnce({ status: 409 });
  render(<AgentCenter />);
  fireEvent.click(await screen.findByText("個人頁面 · 核准"));
  fireEvent.change(screen.getByLabelText(/處理原因/), {target:{value:"重複"}});
  fireEvent.click(screen.getByText("拒絕申請"));
  expect((await screen.findByRole("alert")).textContent).toContain("資料或權限已變更");
  expect(decideProposal).toHaveBeenCalledWith("q","reject","重複");
});

it("defaults to read and discards the secret when the one-time dialog closes", async () => {
  vi.mocked(createAgent).mockResolvedValue({agent,token:"one-time-secret"});
  render(<AgentCenter />);
  fireEvent.click(screen.getByText("Agent 與權限"));
  await screen.findByText("整理助理");
  expect(screen.getByText("https://api-open-scripts.shawnup.com/api/mcp")).toBeTruthy();
  expect(screen.getByText(/X-MCP-Key/)).toBeTruthy();
  fireEvent.click(screen.getByText("新增 Agent"));
  fireEvent.change(screen.getByLabelText("Agent 名稱"), {target:{value:"整理助理"}});
  fireEvent.click(screen.getByText("建立並產生金鑰"));
  expect(await screen.findByText("one-time-secret")).toBeTruthy();
  expect(createAgent).toHaveBeenCalledWith("整理助理","read");
  fireEvent.click(screen.getByText("已保存"));
  await waitFor(()=>expect(screen.queryByText("one-time-secret")).toBeNull());
});

it("can disable an existing agent", async () => {
  vi.mocked(updateAgent).mockResolvedValue({agent:{...agent,enabled:false},token:null});
  render(<AgentCenter />);
  fireEvent.click(screen.getByText("Agent 與權限"));
  fireEvent.click(await screen.findByText("設定權限"));
  fireEvent.click(screen.getByLabelText("啟用此 Agent"));
  fireEvent.click(screen.getByText("儲存設定"));
  await waitFor(()=>expect(updateAgent).toHaveBeenCalledWith(agent,"read",false,false));
});

it("shows discovery evidence and the publication consequence before approval", async () => {
  vi.mocked(listProposals).mockResolvedValue({ total: 1, items: [{
    ...item, operation: "discover_x", current: {}, arguments: {
      payload: { title: "公開台本", postUrl: "https://x.com/author/status/1", usageTerms: "限非商用" }
    },
  }] });
  render(<AgentCenter />);
  fireEvent.click(await screen.findByText("收錄 X 台本"));
  expect(screen.getByText("限非商用")).toBeTruthy();
  expect(screen.getByText("https://x.com/author/status/1")).toBeTruthy();
  expect(screen.getByText(/核准後將公開收錄/)).toBeTruthy();
  expect(decideProposal).not.toHaveBeenCalled();
});

it("lets Studio grant advanced review only to a managed agent", async () => {
  const managed = { ...agent, maxRole: "approver" } as const;
  const environment = { ...agent, id: "env-publish", name: "環境金鑰", environment: true };
  vi.mocked(listAgents).mockResolvedValue([managed, environment]);
  vi.mocked(updateAgent).mockResolvedValue({ agent: { ...managed, role: "approver" }, token: null });
  render(<AgentCenter />);
  fireEvent.click(screen.getByText("Agent 與權限"));
  const [managedButton, envButton] = await screen.findAllByText("設定權限");
  fireEvent.click(envButton);
  expect(screen.queryByRole("radio", { name: /高級審核/ })).toBeNull();
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(managedButton);
  fireEvent.click(screen.getByRole("radio", { name: /高級審核/ }));
  expect(screen.getByText(/包含 X 台本與 DLsite 音聲作品/)).toBeTruthy();
  expect(updateAgent).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("儲存設定"));
  await waitFor(() => expect(updateAgent).toHaveBeenCalledWith(managed, "approver", true, false));
});
