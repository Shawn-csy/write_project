import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ManagementAudit } from "./ManagementAudit";
import { getManagementAudit } from "../../lib/api/managementAudit";

vi.mock("../../lib/api/managementAudit", () => ({ getManagementAudit: vi.fn() }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("shows before and after values and resets pagination when changing source", async () => {
  vi.mocked(getManagementAudit).mockResolvedValue({
    total: 21,
    items: [{ id: "event", targetType: "profile", targetId: "p", actorId: "owner", source: "mcp",
      action: "review", role: "publish", createdAt: 1, before: { status: "pending" }, after: { status: "approved" } }],
  });
  render(<ManagementAudit />);
  fireEvent.click(await screen.findByText("資料補充 · 審核"));
  expect(screen.getByText(/"pending"/)).toBeTruthy();
  expect(screen.getByText(/"approved"/)).toBeTruthy();
  fireEvent.click(screen.getByText("下一頁"));
  await waitFor(() => expect(getManagementAudit).toHaveBeenLastCalledWith("", "", 20, 20));
  fireEvent.change(screen.getByLabelText("操作來源"), { target: { value: "mcp" } });
  await waitFor(() => expect(getManagementAudit).toHaveBeenLastCalledWith("mcp", "", 0, 20));
});

it("allows retry after an error", async () => {
  vi.mocked(getManagementAudit).mockRejectedValueOnce(new Error()).mockResolvedValue({ total: 0, items: [] });
  render(<ManagementAudit />);
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByText("重新整理"));
  expect(await screen.findByText("沒有符合的操作紀錄。")).toBeTruthy();
});
