# Dev 音聲作品定期掃描

正式服務拓樸、發布流程與維運總覽見 [正式架構](../architecture/production-architecture.md)。

這是純後端程式，不使用 GPT 或其他 LLM。原設計每週一台北時間 10:00 由 macOS launchd 執行；Dev 服務與該排程已於 2026-11-11 暫停，目前不會定期掃描。詳見 [停用紀錄](dev-preview-pause-2026-11-11.md)。程式讀取公開來源、比對 Dev 資料庫中的已公開與待審作品，只產生新作候選報告，不建立投稿或發布作品。

來源包括被談聲聆及風橙實驗室的 CxC 公開目錄、風橙及雪白薄紗的官方 Portaly 頁、NEON VOICE 的 YouTube 動態，以及已知社團的 DLsite 目錄。DLsite 社團來源來自既有社團網站、已查核的匯入快照和程式內設定的官網對照。掃描使用繁中目錄、逐頁讀取已販售的 Voice／ASMR 項目，並以商品 ID 比對 Dev 已收錄及待審作品和既有匯入快照。已核對正式目錄的三筆作品保存在 `server/scripts/data/dlsite_audio_discovery_2026-12-21.json`，避免 Dev 目錄落後時重複通知。DLsite 目錄未提供日期時，報告保留空值。Portaly 的商品連結用於比對。來源讀取失敗會列入報告並讓執行程序以非零狀態結束。

程式：`server/scripts/check_audio_work_releases.py`。執行腳本：`scripts/dev/run-audio-work-discovery-dev.sh`。本機排程設定在 `~/Library/LaunchAgents/com.shawnup.write-project-audio-discovery.plist`。狀態檔存於 Dev API 的 `/data/audio-discovery/state.json`，避免重複通知。報告存於 `~/Library/Logs/write-project-audio-discovery/latest.json`；有新候選或錯誤時，也會保留在 `history/` 並發出本機通知。

Dev 資料庫啟動後，可從專案根目錄用工作區程式跑一次，只把報告印到終端：

```sh
./scripts/dev/compose.sh \
  run --no-deps --rm -T --volume "$PWD/server:/app:ro" dev-api-8891 \
  python -B -m scripts.check_audio_work_releases
```

恢復本機 Dev 掃描時，使用這台 Mac 保存的 Compose 設定重建映像：

```sh
./scripts/dev/compose.sh build dev-api-8891
```

變更執行腳本後，複製到 `~/Library/Application Support/OpenScripts/run-audio-work-discovery-dev.sh`。排程放在使用者 Library，避免 macOS 背景服務對 Desktop 資料夾的存取限制。可用下列命令手動執行及檢查：

```sh
launchctl kickstart -k gui/$(id -u)/com.shawnup.write-project-audio-discovery
launchctl print gui/$(id -u)/com.shawnup.write-project-audio-discovery
```

候選作品需要人工核對標題、權利及連結後，再走現有投稿審核流程。首次掃描可能列出過去漏收錄的作品，不代表它們於掃描當天發布。

## 開發環境管理

使用 `./scripts/dev/compose.sh ps` 查看單一專案 `write_project_dev`。本機的 `docker-compose.dev-api-8891.yml` 提供私有設定與外部資料卷，`scripts/dev/stack.yml` 加入 Studio。請勿同時啟動舊版獨立 Studio。開發環境沿用 8890 和 8891，不連線至正式資料庫。
