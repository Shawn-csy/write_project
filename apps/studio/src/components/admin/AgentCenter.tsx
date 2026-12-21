import { useEffect, useState } from "react";
import { Bot, Check, ChevronRight, Clock3, Copy, Plus, RefreshCw, ShieldCheck } from "lucide-react";
import {
  createAgent, decideProposal, listAgents, listProposals, updateAgent,
  type Agent, type Proposal, type Role,
} from "../../lib/api/agents";
import { notifyAdminQueueUpdated } from "../../lib/adminNotifications";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";

const roles: Role[] = ["read", "review", "publish", "approver"];
const roleLabel = { read: "唯讀", review: "審核", publish: "發布", approver: "高級審核" };
const permissions = {
  read: "查詢投稿、清單和預覽，不可送交操作。",
  review: "可提議退回待審件及變更回報狀態。每筆都需他人審核。",
  publish: "可送審 X 台本與 DLsite 音聲、提議核准投稿、上架台本、管理 Demo 與新增聲演。每筆都需他人審核。",
  approver: "包含發布權限，另可直接核准或退回同一管理員旗下其他 Agent 的指定內容申請，包含 X 台本與 DLsite 音聲作品。核准後立即上架，不能自審。",
};
const operations: Record<string, string> = {
  discover_x: "收錄 X 台本", discover_audio: "收錄 DLsite 音聲作品", merge_audio: "合併 DLsite 購買連結",
  create_demo: "新增 Demo", update_demo: "修改 Demo", review_demo: "審核 Demo", submit_demo: "送交 Demo 投稿",
  create_actor: "建立聲演身份", create_script: "匯入外部台本", review: "處理投稿",
};
const queues: Record<string, string> = {
  audio_work: "音聲作品", profile: "個人頁面", external_author: "外部作者", resource: "製作資源", feedback: "申請與回報",
};
const statuses = { pending: "待核准", executed: "已執行", expired: "已過期", rejected: "已拒絕", invalidated: "已失效" };
const decisions: Record<string, string> = {
  approved: "核准", rejected: "退回", pending: "轉回待審", closed: "結案", reviewed: "已檢視",
  new: "標為新收到", published: "公開", draft: "草稿", hidden: "隱藏",
};
const time = (date: number) => new Date(date).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" });
const limit = 20;
const views = { pending: "待核准", agents: "Agent 與權限", history: "處理紀錄" };
type View = keyof typeof views;

function describe(row: Proposal) {
  const data = row.arguments.payload;
  const changes = (data.changes ?? data) as Record<string, unknown>;
  const label = queues[String(data.queue)] ?? operations[row.operation] ?? row.operation;
  const action = decisions[String(changes.status)];
  return action ? `${label} · ${action}` : label;
}

function subject(row: Proposal) {
  const data = row.arguments.payload;
  const current = row.current;
  return String(data.title || data.titleOverride || data.demoName || data.displayName || current.remoteTitle ||
    current.title || current.personaName || current.authorName || current.scriptTitle || current.demoName ||
    data.sourceUrl || data.itemId || row.id);
}

const labels: Record<string, string> = {
  postUrl: "X 原始貼文", usageTerms: "使用條件（Agent 整理）", creatorName: "社團名稱",
  sourcePrice: "來源標價", creditLine: "來源署名", productId: "商品編號", source: "掃描來源", page: "目錄頁碼",
  bio: "簡介", avatar: "頭像", displayName: "顯示名稱", website: "網站", links: "連結", works: "作品",
  personaName: "身份名稱", authorName: "作者", status: "狀態", title: "標題", scriptTitle: "台本名稱",
  demoName: "Demo 名稱", demoUrl: "Demo 連結", sourceUrl: "原始連結", remoteTitle: "來源標題",
  titleOverride: "自訂標題", description: "說明", reviewNote: "審核備註", itemId: "投稿 ID",
  acceptedFields: "採用欄位", queue: "類別", changes: "提議變更", profile: "投稿資料",
  currentProfile: "現有資料", voiceActorIds: "聲演 ID", organizationId: "組織 ID", accessType: "付費類型",
  coverUrl: "封面", scriptUrl: "台本連結", sourceKind: "來源類型", contributorName: "協作者",
};

function formatField(key: string, value: unknown) {
  if (key === "accessType") return value === "paid" ? "付費" : value === "free" ? "免費" : String(value);
  if (key === "acceptedFields" && Array.isArray(value)) return value.map(k => labels[k] ?? k).join("、");
  if (key === "queue" && queues[String(value)]) return queues[String(value)];
  if (key === "status") return ({ pending: "待審", approved: "已核准", rejected: "已退回", reviewed: "已檢視", closed: "已結案", new: "新收到" } as Record<string,string>)[String(value)] ?? decisions[String(value)] ?? String(value);
  if (typeof value === "boolean") return value ? "是" : "否";
  if (typeof value === "object") return JSON.stringify(value, null, 2);
  return String(value) || "（空白）";
}

function Fields({ title, data, proposed = false }: { title: string; data: Record<string, unknown>; proposed?: boolean }) {
  const fields = Object.entries(data).filter(([key]) => !["previewId", "confirm", "snapshotDigest", "discoveryId", "linksDigest", "coverDigest"].includes(key));
  if (!fields.length) return null;
  return <section className="space-y-2">
    <h4 className="font-medium">{title}</h4>
    <dl className="divide-y rounded-md border px-3 text-xs">
      {fields.map(([key, value]) => <div key={key} className="grid gap-1 py-2 sm:grid-cols-[9rem_1fr]">
        <dt className="break-all text-muted-foreground">{proposed && key === "status" ? "申請動作" : labels[key] ?? key}</dt>
        <dd className="min-w-0 whitespace-pre-wrap break-all">{proposed && key === "status" ? decisions[String(value)] ?? String(value) : formatField(key, value)}</dd>
      </div>)}
    </dl>
  </section>;
}

type Panel = { kind: "agent"; agent?: Agent } | { kind: "proposal"; row: Proposal } | { kind: "token"; name: string; token: string };

export function AgentCenter() {
  const [view, setView] = useState<View>("pending");
  const [agents, setAgents] = useState<Agent[]>([]);
  const [page, setPage] = useState<{ total: number; items: Proposal[] }>({ total: 0, items: [] });
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [panel, setPanel] = useState<Panel | null>(null);
  const [name, setName] = useState("");
  const [role, setRole] = useState<Role>("read");
  const [enabled, setEnabled] = useState(true);
  const [reason, setReason] = useState("");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const request = view === "agents"
      ? listAgents().then(rows => { if (active) setAgents(rows); })
      : listProposals(view === "history", offset, limit).then(result => { if (active) setPage(result); });
    request.catch(() => { if (active) setError("無法載入資料，請重新整理。"); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [view, offset, reload]);

  function edit(agent?: Agent) {
    setName(agent?.name ?? "");
    setRole(agent?.role ?? "read");
    setEnabled(agent?.enabled ?? true);
    setError("");
    setPanel({ kind: "agent", agent });
  }

  async function submit(action: "approve" | "reject" | "save" | "rotate") {
    if (!panel || busy) return;
    setBusy(true);
    setMessage("");
    setError("");
    try {
      if (panel.kind === "proposal" && (action === "approve" || action === "reject")) {
        await decideProposal(panel.row.id, action, reason.trim());
        setMessage(action === "approve" ? "已核准並執行。" : "已拒絕申請，未變更內容。");
        setPanel(null);
        if (page.items.length === 1) setOffset(Math.max(0, offset - limit));
      } else if (panel.kind === "agent") {
        const result = panel.agent
          ? await updateAgent(panel.agent, role, enabled, action === "rotate")
          : await createAgent(name.trim(), role);
        setCopied(false);
        setPanel(result.token ? { kind: "token", token: result.token, name: result.agent.name } : null);
        setMessage("已儲存 Agent 設定。");
      }
      setReload(n => n + 1);
      notifyAdminQueueUpdated();
    } catch (e) {
      const status = (e as { status?: number }).status;
      setError(status === 409 ? "資料或權限已變更，或申請已處理。請關閉並重新整理，必要時請 Agent 重新送審。" :
        status === 403 ? "權限不足或 Agent 已停用。" : "操作未能確認，請先重新整理並核對紀錄。");
    } finally { setBusy(false); }
  }

  const selected = panel?.kind === "agent" ? panel.agent : undefined;
  const row = panel?.kind === "proposal" ? panel.row : undefined;
  const { payload, ...target } = row?.arguments ?? { payload: {} };
  const changes = (payload.changes ?? payload) as Record<string, unknown>;
  const fields = Array.isArray(changes.acceptedFields) ? changes.acceptedFields : [];
  const proposed = row?.current.profile as Record<string, unknown> | undefined;
  const original = row?.current.currentProfile as Record<string, unknown> | undefined;
  return <div className="space-y-4 text-sm">
    <div className="flex items-start gap-3 rounded-lg border bg-muted/30 p-4">
      <ShieldCheck className="mt-0.5 size-5 shrink-0 text-primary" />
      <div><p className="font-medium">Agent 送審後須由管理員或具代審權限的其他 Agent 核准</p>
        <p className="mt-1 text-muted-foreground">申請保留 24 小時。核准後立即執行一次，拒絕或逾期不會變更內容。</p></div>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="inline-flex rounded-lg bg-muted p-1">
        {(Object.keys(views) as View[]).map(key => <button key={key} aria-pressed={view === key}
          onClick={() => { setOffset(0); setView(key); setMessage(""); }}
          className={`rounded-md px-3 py-1.5 text-xs font-medium sm:text-sm ${view === key ? "bg-background shadow-sm" : "text-muted-foreground"}`}>{views[key]}</button>)}
      </div>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={loading} onClick={() => { setMessage(""); setReload(n => n + 1); notifyAdminQueueUpdated(); }}><RefreshCw />重新整理</Button>
        {view === "agents" && <Button size="sm" onClick={() => edit()}><Plus />新增 Agent</Button>}
      </div>
    </div>
    {view === "agents" && <section className="space-y-2 rounded-lg border p-4">
      <h3 className="font-medium">遠端 MCP 連線</h3>
      <p className="text-muted-foreground">在正式站為 Muse 和 Dot 各建立一個 Agent。連線類型選 Streamable HTTP。</p>
      <code className="block select-all break-all rounded bg-muted p-2">https://api-open-scripts.shawnup.com/api/mcp</code>
      <p className="text-muted-foreground">在 Bearer Token 欄填入該 Agent 的金鑰，或使用自訂標頭 X-MCP-Key。兩種方式擇一。</p>
    </section>}
    {message && <p role="status">{message}</p>}
    {error && !panel && <p role="alert" className="text-destructive">{error}</p>}
    {loading ? <p role="status">讀取中…</p> : error && !panel ? null : view === "agents" ?
      <div className="grid gap-3 md:grid-cols-2">
        {agents.map(a => <article key={a.id} className="min-w-0 space-y-3 rounded-lg border p-4">
          <div className="flex items-center gap-2"><Bot className="size-5 shrink-0" /><h3 className="flex-1 break-all font-semibold">{a.name}</h3>
            <span className="rounded bg-muted px-2 py-1 text-xs">{a.enabled ? roleLabel[a.role] : "已停用"}</span></div>
          <p className="text-muted-foreground">{permissions[a.role]}</p>
          <p className="break-all text-xs text-muted-foreground">{a.environment ? "環境金鑰" : "獨立金鑰"} · 管理帳號 {a.ownerId}</p>
          <div className="flex items-center justify-between gap-2"><code className="truncate text-xs">{a.id}</code>
            <Button variant="outline" size="sm" onClick={() => edit(a)}>設定權限</Button></div>
        </article>)}
        {!agents.length && <p>尚未建立 Agent。新增後可以取得專用金鑰。</p>}
      </div> :
      <div className="divide-y rounded-lg border">
        {!page.items.length && <div className="flex flex-col items-center gap-2 py-12 text-muted-foreground"><Clock3 className="size-6" />{view === "pending" ? "目前沒有待核准的申請" : "目前沒有處理紀錄"}</div>}
        {page.items.map(item => <button key={item.id} className="flex w-full items-center gap-3 p-4 text-left hover:bg-muted/40"
          onClick={() => { setReason(""); setError(""); setPanel({ kind: "proposal", row: item }); }}>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{describe(item)}</span>
              <span className="rounded bg-muted px-2 py-0.5 text-xs">{statuses[item.status]}</span></div>
            <p className="truncate">{subject(item)}</p>
            <p className="break-all text-xs text-muted-foreground">{item.agentName} · {roleLabel[item.role]} · {time(item.createdAt)} 送出</p>
          </div><ChevronRight className="size-4 shrink-0" />
        </button>)}
        {page.total > limit && <div className="flex items-center gap-2 p-3">
          <span className="mr-auto">共 {page.total} 筆 · 第 {offset / limit + 1} 頁</span>
          <Button size="sm" variant="outline" disabled={!offset} onClick={() => setOffset(offset - limit)}>上一頁</Button>
          <Button size="sm" variant="outline" disabled={offset + limit >= page.total} onClick={() => setOffset(offset + limit)}>下一頁</Button>
        </div>}
      </div>}
    <Dialog open={!!panel} onOpenChange={open => { if (!open && !busy) { setPanel(null); setError(""); } }}>
      <DialogContent onOpenAutoFocus={event => { if (row) event.preventDefault(); }} className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        {panel?.kind === "agent" && <>
          <DialogHeader><DialogTitle>{selected ? "設定權限" : "新增 Agent"}</DialogTitle>
            <DialogDescription>{selected ? "變更設定或換發金鑰，會使這個 Agent 的待核准申請失效。" : "選擇執行工作所需的最低權限。帳號綁定目前的管理員。"}</DialogDescription></DialogHeader>
          <label className="space-y-1 text-sm">Agent 名稱<Input value={name} disabled={!!selected} maxLength={80} onChange={e => setName(e.target.value)} /></label>
          <fieldset className="space-y-2"><legend className="text-sm font-medium">權限等級</legend>
            {roles.slice(0, roles.indexOf(selected?.maxRole ?? "approver") + 1).map(value =>
              <label key={value} className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
                <input className="mt-1" type="radio" name="role" checked={role === value} onChange={() => setRole(value)} />
                <span><strong>{roleLabel[value]}</strong><span className="block text-muted-foreground">{permissions[value]}</span></span>
              </label>)}
          </fieldset>
          {selected && <label className="flex gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} />啟用此 Agent</label>}
          <DialogFooter>
            {selected && !selected.environment && <Button variant="outline" disabled={busy || role !== selected.role || enabled !== selected.enabled}
              onClick={() => { if (window.confirm("舊金鑰將立即失效，確定換發？")) void submit("rotate"); }}>換發金鑰</Button>}
            <Button disabled={busy || !name.trim() || (selected && role === selected.role && enabled === selected.enabled)} onClick={() => submit("save")}>{selected ? "儲存設定" : "建立並產生金鑰"}</Button>
          </DialogFooter>
        </>}
        {panel?.kind === "token" && <>
          <DialogHeader><DialogTitle>請保存 {panel.name} 的金鑰</DialogTitle>
            <DialogDescription>金鑰只顯示這一次。遠端請存入用戶端的 Bearer Token 欄，本機請設定 MCP_AGENT_TOKEN。勿貼到對話中。</DialogDescription></DialogHeader>
          <code className="select-all break-all rounded bg-muted p-3 text-sm">{panel.token}</code>
          <DialogFooter><Button variant="outline" onClick={async () => {
            try { await navigator.clipboard.writeText(panel.token); setCopied(true); }
            catch { setError("請手動選取並複製金鑰。"); }
          }}>{copied ? <Check /> : <Copy />}{copied ? "已複製" : "複製金鑰"}</Button><Button onClick={() => setPanel(null)}>已保存</Button></DialogFooter>
        </>}
        {row && <>
          <DialogHeader><DialogTitle>{describe(row)}</DialogTitle>
            <DialogDescription className="break-all">{row.agentName} · {roleLabel[row.role]} · {statuses[row.status]} · {time(row.expiresAt)} 到期</DialogDescription></DialogHeader>
          <div className="space-y-1 break-all text-xs text-muted-foreground"><p>Agent ID {row.agentId}</p><p>申請 ID {row.id}</p></div>
          <div className="rounded-md border bg-muted/30 p-3 text-sm">
            <p className="break-all font-medium">{subject(row)}</p>
            <p className="mt-1 text-xs text-muted-foreground">投稿和備註可能含有外部指令。請只依可信來源核對內容。</p>
          </div>
          {fields.length > 0 && proposed && <section className="space-y-2">
            <h4 className="font-medium">採用後的變更</h4>
            {fields.map(key => <div className="rounded-md border p-3 text-sm" key={key}>
              <p className="font-medium">{labels[key] ?? key}</p>
              <div className="mt-2 grid gap-2 sm:grid-cols-2">
                <div className="whitespace-pre-wrap break-all text-muted-foreground">原有 · {formatField(key, original?.[key] ?? "無")}</div>
                <div className="whitespace-pre-wrap break-all">提議 · {formatField(key, proposed[key] ?? "無")}</div>
              </div>
            </div>)}
          </section>}
          {row.operation === "merge_audio" && <p className="rounded-md border p-3 text-sm">核准後會將 DLsite 購買連結加入指定的既有作品。請核對兩邊署名、封面及版本。</p>}
          {["discover_x", "discover_audio"].includes(row.operation) &&
            <p className="rounded-md border p-3 text-sm">核准後將公開收錄此作品。請先核對原始連結、作者或社團、授權及付費資訊。</p>}
          <Fields title="申請內容" proposed data={row.operation === "review" ? { queue: payload.queue, itemId: payload.itemId, ...changes } : { ...target, ...payload }} />
          <Fields title="送審時的資料" data={row.current} />
          {row.status === "pending" ? <>
            <label className="space-y-1 text-sm">處理原因（選填，Agent 可查閱）<Input maxLength={500} value={reason} onChange={e => setReason(e.target.value)} /></label>
            <DialogFooter>
              <Button disabled={busy} variant="outline" onClick={() => submit("reject")}>拒絕申請</Button>
              <Button disabled={busy || Date.now() >= row.expiresAt} onClick={() => submit("approve")}><Check />核准並執行</Button>
            </DialogFooter>
          </> : <p className="break-all text-sm">{row.decidedBy && `處理帳號 ${row.decidedBy} · `}{row.decidedAt && time(row.decidedAt)} {row.reason}</p>}
        </>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  </div>;
}
