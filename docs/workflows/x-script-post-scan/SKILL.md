---
name: x-script-post-scan
description: 用 Codex 側邊欄已登入的 X 批次搜尋公開台本標籤，將貼文去重並寫成本機文字檔，再離線核對候選。適用於重跑 X 台本掃描、蒐集免費台本貼文或檢查台本是否已收錄。
---

# X 台本貼文掃描

1. 從同一個 repo 根目錄啟動 `python3 -B scripts/ops/collect-x-script-posts.py`。保留前景程序，使用輸出的完整本機網址。預設每次建立新的 `~/Downloads/open-scripts-x/` 批次目錄。搜尋式維護於該 Python 檔的 `QUERIES`。
2. 在已登入 X 的側邊欄瀏覽器執行 [browser-run.md](browser-run.md) 的 CUA 腳本。保留使用者原本的分頁，在同一瀏覽器開暫用分頁。需要登入時，依瀏覽器的接手流程請使用者操作。
3. 確認本機頁面顯示「批次已儲存」，結束這次瀏覽器操作。讀取接收器的終端輸出以取得目錄，檢查 `manifest.json` 的各組命中數。來源錯誤有存檔時可保留批次，需重跑時啟動新的接收器和暫用分頁。
4. 整批寫完後再讀 `posts.jsonl`。公開台本候選需有作者發表的台本線索，與已收錄目錄核對時以原文連結、作者及標題為準。Open Scripts 的公開目錄 API 為 `https://api-open-scripts.shawnup.com/api/public-bundle?sections=externalPublicScripts,scripts`。貼文寫明使用條件就整理進報告，其餘維持待確認。提供 `posts.txt` 及核對結果給使用者。資料範圍是公開貼文與其中的連結。
