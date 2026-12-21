# 工具與檢查

| 目錄 | 用途 |
|---|---|
| `release/` | 發布、候選環境、schema 遷移、Pages 建置和內容刷新 |
| `ops/` | 備份、監控、Cloudflare 同步與快取維護 |
| `checks/` | CI、文件、建置、公開路由和 Nginx 檢查 |
| `dev/` | 本機工作室預覽、MCP、效能量測與資料準備 |
| `tests/` | 工具測試及建置用測試資料 |

從 repo 根目錄執行 `bash scripts/ci.sh` 或 `bash scripts/test.sh`。資料目錄的匯入和修復工具隨後端維護，位於 `server/scripts/`。環境設定見 [deploy/](../deploy/README.md)。

## X 公開台本貼文收集

在 Codex 裡執行 [X 台本貼文掃描技能](../docs/workflows/x-script-post-scan/SKILL.md)。技能用側邊欄已登入的 X 搜尋台本標籤，整批傳給本機的 `scripts/ops/collect-x-script-posts.py` 存檔，可用同一流程重跑。

每次會在 `~/Downloads/open-scripts-x/` 建立一個獨立的批次目錄。用 `posts.txt` 閱讀原帖、用 `posts.jsonl` 批次比對資料，並用 `manifest.json` 查各組搜尋的命中數和失敗原因。每組最多收 25 則，跨搜尋依貼文 ID 去重。收集完成後，再用存好的批次做一次候選核對。
