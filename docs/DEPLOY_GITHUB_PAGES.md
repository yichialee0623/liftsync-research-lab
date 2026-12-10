# 部署到 GitHub Pages（個人獨立 Repository）

只發佈 `app/`（純靜態）。公開站只含合成示範資料；使用者匯入的 ZIP 只在其瀏覽器記憶體中處理。`data-private/` 被 `.gitignore` 排除，工作流程另有檢查。

```bash
# 1. 在自己的帳號建立空的 repository（例如 liftsync-research-lab），不要 fork 或推到團隊 repo
git remote add origin https://github.com/<你的帳號>/liftsync-research-lab.git
git push -u origin replay-v0.2:main
```
2. Repository → Settings → Pages → Source 選 **GitHub Actions**，等 workflow 完成。
3. 網址：`https://<你的帳號>.github.io/liftsync-research-lab/`（網站使用相對路徑，子路徑可運作；瀏覽器測試已涵蓋子路徑）。
