# 05 · Observability

| 概念 | 解決嘅問題同無保護時嘅結果 | 項目做法同閱讀位置 | 代價同企業用途 |
| --- | --- | --- | --- |
| Request ID 同 correlation ID | HTTP 200 同 worker error 喺兩份 log，冇共同 ID 容易追錯申請。 | [trace.ts](../backend/src/observability/trace.ts) 為每個 HTTP request 建唯一 ID，合法傳入嘅 UUID 可延續 correlation。Audit、outbox、job data 同 worker log 傳同一個 correlation ID。 | Correlation ID 用來查找，唔等同授權。多服務可考慮 W3C trace context 或 OpenTelemetry。 |
| Structured JSON logs | 文字 log 難按欄位追蹤同聚合，直接印 body 又可能洩漏資料。 | [logger.ts](../backend/src/observability/logger.ts) 用 Pino，trace 只寫 allow-listed IDs、status、時間、attempt 同已篩選原因。 | 有限欄位令排查深層故障時要查 SQL 或更細緻嘅受控 telemetry。生產可加 retention、敏感資料處理同存取管制。 |
| Duration 同 latency percentiles | Average 會掩蓋一小群慢 requests。 | [metrics.ts](../backend/src/observability/metrics.ts) 用最近最多 1,000 個 request 同 worker 樣本計 nearest-rank p50/p95/p99。 | 樣本少時 p99 會跳。企業監察可用長期 histogram 同 error rate。 |
| Queue/outbox backlog 同 failures | 系統繼續回 200，但 relay 或 worker 停咗，異步工作一直積壓。 | Admin dashboard 一齊查 Redis queue counts、SQL unpublished rows 同 worker/relay heartbeat。 | 要結合處理時長同 backlog 上升速度先知道需唔需要介入。排隊深度高唔一定代表故障。 |
| Liveness 同 readiness | 容器活着，依賴未得都可能接收流量。 | [app.ts](../backend/src/app.ts) 嘅 `/health/live` 只檢查 HTTP process，`/health/ready` 額外 ping Redis 同查 SQL。 | Readiness 太嚴會令上游切走有部分功能嘅服務。Worker 延遲由獨立 dashboard 診斷。 |

## 重現同追查

去 Learning Lab → Observability，跑「Trace an approval that succeeds while email fails」。記低結果嘅 correlation ID，放入同頁或者 Dashboard 嘅搜尋框。由 HTTP 200 跟到 SQL audit 同 outbox，再睇 relay enqueue、worker 開始、每次失敗同 dead-letter row。第二次搜尋會見到最新保存嘅 entries。

```mermaid
sequenceDiagram
  participant B as Browser
  participant A as API
  participant S as SQL
  participant Q as Queue
  participant W as Worker
  B->>A: Approve
  A->>S: Write audit and outbox with correlation ID
  A-->>B: 200 and X-Correlation-ID
  S->>Q: Relay adds correlated job
  Q->>W: Attempt 1
  W-->>Q: Injected SMTP failure
  Q->>W: Retry with jitter
  W-->>Q: Terminal failure on attempt 4
  Q->>S: Relay reconciles dead letter
  B->>A: Look up correlation ID
  A-->>B: HTTP, SQL, relay, and worker evidence
```

```sh
docker compose logs api relay worker
```

可以用 `rg` 揀出指定 correlation ID。Redis 每個 trace 最多保存最近 100 條 entries，最後一次寫入後約 24 小時過期。Redis telemetry 寫入係 best effort，SQL audit、outbox 同 dead-letter table 可以補返持久記錄。例子中注入失敗原因會寫入 job 同 log，真正 driver errors 以 error 類別呈現，避免將密碼、JWT、金額或 SQL parameters 寫入 log。只印 `"email failed"` 係容易做但難定位事件嘅方式，最少應帶上 correlation ID、event ID 同 attempt。
