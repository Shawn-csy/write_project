# Agent 後台架構評估

依據儲存庫程式與部署設定進行靜態檢查，另以本機測試驗證 API 和 MCP。正式環境的實際版本、流量和可用性未量測。

## 決策

維持 FastAPI、PostgreSQL、Studio 和 Pages。先支援管理員在場的操作。現階段可以沿用同一套審核規則，不需要第二個管理後端、訊息佇列服務或另建一份投稿資料庫。若要讓機器人無人值守，優先處理權限和核准紀錄。

| 層次 | 現況及影響 | 建議 |
|---|---|---|
| 入口 | 本機 stdio 由 client 啟動，離線時不會自己接收事件。受管 Agent 啟動器只接收選定金鑰，舊式腳本載入專案 .env | 互動模式保留 stdio。常駐工作用獨立環境，只提供所需憑證 |
| 身分 | 獨立 Agent 綁定建立者，環境金鑰沿用指定 owner。兩者的寫入都需經 Studio 人工核准，申請有效 24 小時 | 無人值守時使用隔離的唯讀帳號。人類以已登入的 Studio 帳號核准指定對象、版本和欄位，伺服器記錄核准者、期限與單次使用狀態 |
| 業務規則 | Studio 與 MCP 共用投稿、音聲作品、Demo、身份與資源服務。音聲作品核准和外部台本匯入將身份整合與稽核放在同一交易中 | 檔案和快取刷新仍有資料庫以外的副作用。逾時先查現況，避免重複執行 |
| 通知 | 投稿會留在資料庫，Email 採盡力投遞，Demo 另有刷新標記 | 初期定時查待審總覽與分頁，按類別、ID 和版本去重。若要求即時送達與可靠重試，交易內寫入 outbox，由背景程序重送、記錄失敗並定期對帳 |
| 上架 | 資料寫入、API 可見、Pages 靜態頁刷新為不同階段。現有發布狀態是全站層級 | Agent 分開回報已儲存、已核對公開資料、已核對靜態頁。單筆確認需檢查目標頁或發布快照 |
| 可用性 | 正式 Mac 承載入口、API、PostgreSQL 和本機媒體，D1/R2 為公開讀取備援 | 可接受停機就維持現況。若要求 Mac 關機仍可寫入，需讓 API、資料庫和必要媒體在常開主機運行，並驗證備份還原及切換流程 |

## 上線順序

1. 先部署 Dev 後端，檢查唯讀總覽、單筆預覽、核准、重送衝突與 Studio 顯示。確認現有外部整合沒有依賴 MCP 密鑰修改或刪除台本。
2. 正式環境先限人工操作。維持認領、刪除、管理員權限與廣告發布由 Studio 處理。操作紀錄已可在 Studio 依來源和類別查詢，沒有完整的版本還原能力。
3. 加入定時通知前，使用獨立唯讀金鑰，確認重啟後不漏報且不重複通知。通知只傳摘要，敏感證明留在後台。
4. Discord 等通知先導向 Studio 管理中心。遠端核准需另做身分綁定及重試規則。本機 PostgreSQL 16 已驗證兩筆同時核准同一份 Agent 聲演資料補充申請的請求，只有一筆成功。其他工作流程應各自驗證並行行為。

## 核對依據

- [正式架構與內容發布](production-architecture.md)、[部署設定](../../deploy/compose.prod.yml)、[入口設定](../../deploy/nginx/default.conf)
- [認證](../../server/dependencies.py)、[本機工具](../../server/mcp_server/server.py)、[審核 API](../../server/routers/mcp_reviews.py)、[Studio 審核](../../server/routers/admin.py)
- [投稿通知](../../server/services/admin_notifications.py)、[Demo 刷新](../../server/services/demo_publication.py)、[發布狀態](../../server/services/publication_status.py)

- [Agent 管理中心使用與部署](local-external-script-mcp.md)、[管理 API](../../server/routers/agent_center.py)、[人工核准](../../server/services/agent_approvals.py)
