# 執行一次 X 側邊欄收集

先在 CUA 單獨執行 `await cua.getState()` 初始化，確認側邊欄登入的 X 瀏覽器。將下方 `receiverUrl` 替換成本機接收器剛印出的網址。`iab` 是 Codex 側邊欄瀏覽器；如使用者明確指出其他瀏覽器，選取該瀏覽器的 ID。這段腳本在同一個 CUA 呼叫內完成收集與存檔，只回傳每組筆數與狀態。

```javascript
{
  const receiverUrl = "RECEIVER_URL";
  const receiver = await cua.createBrowserTab("iab", receiverUrl);
  const browser = await agent.browsers.get("iab");
  const queries = JSON.parse(await receiver.playwright.locator("#queries").textContent());
  const tab = await browser.tabs.new();
  await tab.goto("https://x.com/search?q=" + encodeURIComponent(queries[0]) + "&f=live");

  const searchBox = tab.playwright.getByRole("combobox", {name: /搜尋條件|Search query/i});
  await searchBox.waitFor({state: "visible", timeoutMs: 8000});
  const latest = tab.playwright.getByRole("tab", {name: /^(最新|Latest)$/});
  const articles = tab.playwright.getByRole("article");
  const empty = tab.playwright.getByText(/沒有找到|找不到任何|沒有結果|No results/i).first();
  const searches = [];

  for (const [index, query] of queries.entries()) {
    const posts = new Map();
    try {
      if (index > 0) {
        await searchBox.fill(query);
        await searchBox.press("Enter");
      }
      await latest.waitFor({state: "visible", timeoutMs: 8000});
      if (await latest.getAttribute("aria-selected") !== "true") await latest.click();
      await articles.first().or(empty).waitFor({state: "visible", timeoutMs: 9000});

      for (let page = 0, unchanged = 0; page < 6 && unchanged < 2 && posts.size < 25; page++) {
        const previous = posts.size;
        const rows = await articles.evaluateAll(cards => cards.flatMap(card => {
          const time = card.querySelector("time");
          const createdAt = time?.getAttribute("datetime");
          const url = time?.closest("a")?.href;
          const body = card.querySelector('[data-testid="tweetText"]');
          const text = body?.innerText?.trim();
          if (!url || !createdAt || !text) return [];
          const links = [...body.querySelectorAll('a[href^="https://t.co/"]')].map(link => {
            const expanded = link.getAttribute("title");
            return expanded?.startsWith("https://") ? expanded : link.href;
          });
          return [{url, createdAt, text, links}];
        }));
        for (const row of rows) {
          const key = new URL(row.url).pathname;
          if (!posts.has(key) && posts.size < 25) posts.set(key, row);
        }
        unchanged = posts.size === previous ? unchanged + 1 : 0;
        if (!rows.length || posts.size === 25 || unchanged === 2 || page === 5) break;
        await tab.playwright.locator("body").press("PageDown");
        await tab.playwright.domSnapshot();
      }
      if (new URL(await tab.url()).searchParams.get("q") !== query) {
        posts.clear();
        throw Error("無法確認 X 正在顯示這組搜尋條件");
      }
      if (!posts.size && !await empty.isVisible()) {
        throw Error("頁面沒有可辨識的貼文或空結果提示");
      }
      searches.push({query, status: posts.size ? "ok" : "empty", posts: [...posts.values()]});
    } catch (error) {
      searches.push({query, status: "error", posts: [...posts.values()], error: String(error).slice(0, 220)});
    }
  }

  await receiver.playwright.getByLabel("貼文批次").fill(JSON.stringify({searches}));
  await receiver.playwright.getByRole("button", {name: "儲存本批貼文"}).click();
  await receiver.playwright.getByRole("heading", {name: "批次已儲存"}).waitFor({state: "visible", timeoutMs: 8000});
  nodeRepl.write(searches.map(({query, status, posts, error}) => ({query, status, posts: posts.length, error})));
}
```

若側邊欄未登入，搜尋欄不會出現。先檢查暫用分頁的頁面狀態，必要時交給使用者完成登入，再重新執行整批。失敗紀錄存於批次的 `manifest.json`。
