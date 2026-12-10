# Employee Expense Lab 學習計劃

建議分 **8 節，每節 45–60 分鐘**，用兩星期完成。你已經識 React、Express、TypeScript 同 SQL，所以每節由一個 backend 問題出發，先估結果，再跑一次，最後用 HTTP 回應、SQL 記錄或者 queue 狀態解釋發生咗咩事。

| 節次 | 主題 | 完成標準 |
| --- | --- | --- |
| 0 | 啟動同定位（已完成） | 分到 API、CloudBeaver 同 SQL Server 嘅入口，查到 demo 資料 |
| 1 | 申請、批核同付款 | 由一張開支單追到三次狀態轉移、audit 同通知 |
| 2 | Transaction 同 concurrency | 解釋重複提交、同步批核撞版本同 rollback 有咩分別 |
| 3 | Outbox、retry 同 replay | 證明 relay crash 可恢復，重送時 SQL receipt 點樣防止重複處理 |
| 4 | Authorization 同資料範圍 | 用兩個帳戶重現 401、403、404，睇到拒絕發生喺邊一層 |
| 5 | SQL performance 同匯出 | 用實測數字比較 index、pagination、CSV 同連線池 |
| 6 | Observability 同故障排查 | 用一個 correlation ID 追到批核成功同寄信失敗 |
| 7 | 綜合練習 | 獨立驗證一條 backend invariant，對照 integration test |

## 第 0 節 · 啟動同定位

- [x] 喺專案目錄執行 `docker compose up --build -d` 同 `docker compose ps -a`。確認 `migrate` 以 code 0 完成，同埋 [API readiness](http://localhost:4000/health/ready) 顯示 SQL Server 同 Redis 都可用。
- [x] 用 [報銷 app](http://localhost:3000/) 嘅 Admin demo 帳戶登入，確認睇到 **Learning Lab**。帳戶同密碼見 [README](../README.md#demo-帳戶)。
- [x] 喺 [CloudBeaver](http://localhost:8978/) 完成首次管理員設定，再連 `sqlserver`、port `1433`、database `ExpenseLab`。用 `expense_app` 跑 `SELECT COUNT(*) FROM dbo.benchmark_expenses;`，預期見到 100,000。CloudBeaver 設定逾時嘅處理方法見 [連線指引](../README.md)。
- [x] 睇 [架構圖同 ER diagram](00-architecture.md)，試下指出邊個 process 寫 outbox、邊個發布、邊個寄信。

## 第 1 節 · 跑一次完整業務流程

- [ ] 用 Employee A 建立一張有 `0.10` 同 `0.20` 兩個項目嘅開支單，確認總額係 `0.30`，再提交。
- [ ] 切換 Manager A 批核，再用 Finance 登記付款。喺 **Audit Logs** 核對 `DRAFT → PENDING_APPROVAL → APPROVED → PAID`，再去 [Mailpit](http://localhost:8025/) 睇批核通知。
- [ ] 用同一個 expense ID 對照 `expenses`、`expense_items`、`audit_logs` 同 `outbox_events`。記低邊個動作會產生 outbox row。
- [ ] 睇 [expense workflow](../backend/src/modules/expenses/workflow.ts)、[金額同狀態規則](../backend/src/modules/expenses/model.ts) 同 [SQL migration](../database/migrations/001-expenses.sql)。

## 第 2 節 · 驗證 Transaction 同 concurrency

- [ ] **Submit the same request ten times**。睇十個請求點樣得到一個原始成功回應同九次 replay，然後核對一筆 submission audit。同一 key 換 payload 應該收到 `IDEMPOTENCY_CONFLICT`。
- [ ] **Approve concurrently from two manager sessions**。兩個 session 同時用同一個 `ROWVERSION`，預期一個 200、一個 409，SQL 只留一筆 approval audit 同一筆 approval outbox event。
- [ ] **Inject an error before commit**。對照故障前後嘅狀態同版本，確認仍然待批，亦冇新增 approval audit 或 outbox event。再跑 **Attempt an invalid transition**，比較點解另一個 409 係 `INVALID_TRANSITION`。
- [ ] 用自己嘅說法解釋 idempotency key、`ROWVERSION` 同 transaction 各自保護邊個 invariant。對照 [Concurrency 教學](01-concurrency.md)、[idempotency 實作](../backend/src/modules/expenses/idempotency.ts) 同 [更新 SQL](../backend/src/modules/expenses/queries.ts)。

## 第 3 節 · 拆解非同步處理

- [ ] 跑 **Stop and restart the worker**。先睇 job 留喺 waiting，再睇 worker 回復後點樣完成。喺 [Bull Board](http://localhost:4000/queues/) 對照 queue 狀態。
- [ ] 跑 **Crash the relay after publishing**，睇 relay 點樣用同一個 job ID 補返 publish 標記。再跑 **Publish the same event multiple times**，核對 SQL 只有一筆 `processed_events` receipt。
- [ ] 跑 **Force email failure and inspect retries** 同 **Replay a failed event**。記低實際 attempt count、一次 next retry time、dead-letter row 同 replay 結果。
- [ ] 睇 [relay](../backend/src/modules/outbox/relay.ts)、[consumer](../backend/src/workers/consumer.ts) 同 [Async processing 教學](02-async-processing.md)。試解釋 SMTP 已 accept 而 SQL receipt 仲未 commit 時，如果 worker crash，點解可能會寄多封。

## 第 4 節 · 驗證權限邊界

- [ ] 喺 **Authorization** tab 用 Employee A 讀 Employee B 嘅開支，再試由 Manager A 批核分派畀 Manager B 嘅開支。預期兩個越界請求都收到 404。
- [ ] 用 Employee 呼叫付款 endpoint，預期 403。再送 invalid 同 expired JWT，預期兩個都係 401。
- [ ] 跑 **Change or delete an audit entry**，確認 app login 嘅 UPDATE 同 DELETE 都收到 SQL error 229，而原 audit row 保留。
- [ ] 睇 [JWT 驗證](../backend/src/modules/auth/session.ts)、[record scope](../backend/src/modules/expenses/queries.ts) 同 [SQL grants](../database/migrations/003-benchmark-and-grants.sql)，再用 [Security 教學](03-security.md) 對照 application scope 同 SQL Server RLS。

## 第 5 節 · 量度 SQL 同 CSV 效能

- [ ] 喺 **Database performance** tab 跑 composite index、`DATEDIFF` 同 pagination 三組比較。每組跑三次，記錄同一批資料嘅 row count、logical reads 同 duration，再揀一組用 [SQL plan script](../database/benchmark-plans.sql) 對照實際計劃。
- [ ] 用 submitted time 同 ID 畫出 keyset cursor 嘅排序規則，解釋兩行時間相同點樣決定先後，同埋 OFFSET 點解方便跳頁。
- [ ] 比較 buffered 同 streaming CSV 嘅 row count、byte count 同 heap/RSS 變化，再去 **Export Reports** 請求並下載一份真實報表。跑埋 pooled 同 fresh connections 對比。
- [ ] 寫低一個取捨，例如 streaming 嘅記憶體同連線佔用，或者 composite index 嘅查詢同寫入成本。對照 [Database performance 教學](04-database-performance.md) 同 [streaming export 實作](../backend/src/modules/exports/service.ts)。

## 第 6 節 · 用證據排查故障

- [ ] 跑 **Trace an approval that succeeds while email fails**，抄低 correlation ID，貼入 **Find a request trace**。
- [ ] 用同一個 ID 對照 HTTP 200、`audit_logs` 嘅 `APPROVED`、outbox publish、worker attempts 同 dead-letter failure。寫一條按時間排列嘅事件紀錄。
- [ ] 睇 Admin dashboard 嘅 queue backlog、outbox backlog、failed jobs 同 worker duration。比較「worker 停咗，job 一直等緊」同「worker 喺度跑，但 SMTP 失敗」會見到咩指標。
- [ ] 睇 [Observability 教學](05-observability.md)、[trace 實作](../backend/src/observability/trace.ts) 同 [metrics 實作](../backend/src/observability/metrics.ts)。解釋 request ID 同 correlation ID 各用嚟查咩。

## 第 7 節 · 綜合練習

- [ ] 揀一條 invariant，例如「一張單只可以批核一次」或者「原本批核成功後，寄信失敗可以獨立 replay」。
- [ ] 先寫低預期 HTTP 結果、SQL rows 同 queue／trace 證據，然後用 UI 或 [Swagger](http://localhost:4000/docs/) 重現。記錄邊一步與預期有出入，同埋下一步會查邊個元件。
- [ ] 跑 `npm test` 同 `npm run test:integration`，喺 [integration tests](../tests/integration.test.ts) 搵返相應斷言。比較自動化測試同你人手驗證覆蓋咗邊啲條件。
- [ ] 用五句總結，交代問題、實測證據、負責嘅元件、方案限制，同埋喺企業場景會點監察或處理。
