import { useEffect, useState } from "react";
import { getManagementAudit, type ManagementEvent } from "../../lib/api/managementAudit";

const targets: Record<string, string> = {
  external_script: "外部台本", demo: "Demo", voice_actor: "聲演身份", audio_work: "音聲作品",
  external_author: "外部作者", profile: "資料補充", resource: "新增資源", feedback: "回報與申請",
  agent: "Agent 權限", approval: "核准決定", recording: "錄音身份", author_page: "作者頁面", claim: "身份認領", admin: "管理員權限",
};
const actions: Record<string, string> = {
  approve: "核准執行", reject: "拒絕申請", rotate: "換發金鑰", publish: "刊登", create: "新增", update: "編輯", delete: "刪除", review: "審核", submit: "投稿", grant: "授權", revoke: "撤銷",
};
const roles = { admin: "管理員", read: "唯讀", review: "審核", publish: "發布", approver: "高級審核" };
const statuses: Record<string, string> = {
  pending: "待審", approved: "已核准", rejected: "已退回", new: "新收到",
  reviewed: "已檢視", closed: "已結案", published: "已發布",
};
const limit = 20;
const control = "rounded-md border bg-background px-3 py-1.5 disabled:opacity-50";

function AuditEntry({ event }: { event: ManagementEvent }) {
  const status = String(event.after.status ?? "");
  return (
    <details className="py-3">
      <summary className="cursor-pointer break-words">
        <span className="font-medium">{targets[event.targetType] ?? event.targetType} · {actions[event.action] ?? event.action}</span>
        {status && <span className="ml-2">{statuses[status] ?? status}</span>}
        <span className="ml-2 text-xs text-muted-foreground">
          {event.source === "mcp" ? "MCP" : "Studio"}（{roles[event.role]}） · {new Date(event.createdAt).toLocaleString("zh-TW")}
        </span>
      </summary>
      <div className="mt-2 break-all text-xs text-muted-foreground">操作帳號 {event.actorId} · 對象 ID {event.targetId}</div>
      <div className="mt-2 grid gap-2 md:grid-cols-2">
        {(["before", "after"] as const).map(key => (
          <div key={key} className="min-w-0 rounded-md bg-muted/50 p-3">
            <div className="mb-1 font-medium">{key === "before" ? "變更前" : "變更後"}</div>
            <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all text-xs">{JSON.stringify(event[key], null, 2)}</pre>
          </div>
        ))}
      </div>
    </details>
  );
}

export function ManagementAudit() {
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [offset, setOffset] = useState(0);
  const [revision, refresh] = useState(0);
  const [page, setPage] = useState<{ total: number; items: ManagementEvent[] } | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    setPage(null);
    setError(false);
    getManagementAudit(source, target, offset, limit).then(
      result => { if (active) setPage(result); },
      () => { if (active) setError(true); },
    );
    return () => { active = false; };
  }, [source, target, offset, revision]);

  return (
    <section aria-label="管理操作紀錄" className="space-y-3 text-sm">
      <div className="flex flex-wrap gap-2">
        <select aria-label="操作來源" className={control} value={source} onChange={e => { setSource(e.target.value); setOffset(0); }}>
          <option value="">所有來源</option><option value="mcp">MCP</option><option value="studio">Studio</option>
        </select>
        <select aria-label="操作對象" className={control} value={target} onChange={e => { setTarget(e.target.value); setOffset(0); }}>
          <option value="">所有類別</option>
          {Object.entries(targets).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
        <button type="button" className={control} onClick={() => { setOffset(0); refresh(n => n + 1); }}>重新整理</button>
      </div>
      {error ? <p role="alert">無法讀取操作紀錄，請重新整理。</p> : !page ? <p role="status">讀取中…</p> : (
        <>
          <div className="divide-y">
            {page.items.map(event => <AuditEntry key={event.id} event={event} />)}
            {!page.items.length && <p>沒有符合的操作紀錄。</p>}
          </div>
          <div className="flex items-center gap-2">
            <span className="mr-auto text-muted-foreground">共 {page.total} 筆 · 第 {offset / limit + 1} 頁</span>
            <button type="button" className={control} disabled={!offset} onClick={() => setOffset(offset - limit)}>上一頁</button>
            <button type="button" className={control} disabled={offset + limit >= page.total} onClick={() => setOffset(offset + limit)}>下一頁</button>
          </div>
        </>
      )}
    </section>
  );
}
