# 00 · 系統架構

員工建立同提交開支，獲分派嘅經理批核或拒絕，財務再登記付款。Express API 負責同步決定，SQL Server 儲存業務狀態同歷史。批核成功後，獨立 relay 將 SQL outbox event 發畀 BullMQ。Worker 負責寄信同串流匯出，Mailpit 喺本機收信。

```mermaid
flowchart LR
  React --> API["Express API"]
  API --> SQL["SQL Server"]
  SQL --> Relay["Outbox relay"]
  Relay --> Queue["Redis / BullMQ"]
  Queue --> Worker
  Worker --> SQL
  Worker --> Mailpit
  Worker --> Files["CSV volume"]
  Files --> API
  CloudBeaver --> SQL
  RedisInsight --> Queue
```

## 開支狀態

```mermaid
stateDiagram-v2
  [*] --> DRAFT: Employee creates
  DRAFT --> PENDING_APPROVAL: Employee submits
  PENDING_APPROVAL --> APPROVED: Assigned manager approves
  PENDING_APPROVAL --> REJECTED: Assigned manager rejects
  APPROVED --> PAID: Finance records payment
```

## ER diagram

```mermaid
erDiagram
  roles ||--o{ users : grants
  users o|--o{ users : manages
  users ||--o{ expenses : submits
  users ||--o{ expenses : assigned
  expenses ||--|{ expense_items : contains
  users ||--o{ audit_logs : acts
  expenses ||--o{ audit_logs : records
  users ||--o{ idempotency_keys : scopes
  expenses ||--o{ idempotency_keys : replays
  expenses o|--o| outbox_events : approval
  users ||--o{ export_jobs : owns
  export_jobs o|--o| outbox_events : requests
  outbox_events ||--o| processed_events : receives
  outbox_events ||--o{ dead_letter_jobs : fails
  benchmark_expenses {
    int id PK
    int department_id
    datetime2 submitted_at
    decimal amount
  }
```

| 表 | 用途 |
| --- | --- |
| `roles` | 以 foreign key 限制用戶角色。 |
| `users` | 登入 identity、password hash、目前角色同員工嘅直屬經理。 |
| `expenses` | 一筆申請嘅業務狀態、貨幣、精確總額同 `ROWVERSION`。 |
| `expense_items` | 一筆開支申請入面嘅逐項描述同精確金額。 |
| `audit_logs` | 每次狀態改動嘅 actor、前後狀態、correlation ID 同時間。 |
| `idempotency_keys` | 保存 key 所屬用戶、operation、payload hash 同原始成功回應。 |
| `outbox_events` | 同業務交易一齊寫入需要異步處理嘅事件。 |
| `processed_events` | 消費者針對 event ID 嘅持久處理收據。 |
| `dead_letter_jobs` | 保存耗盡重試嘅 queue job、原因同 replay 歷史。 |
| `export_jobs` | 背景報表 owner、進度、完成時間同行數。 |
| `benchmark_expenses` | 100,000 筆可重現嘅合成數據。只喺呢張表比較 index 策略。 |
| `schema_migrations` | 紀錄已執行嘅 migration。 |

## 由請求跟到資料庫

1. OpenAPI 列出每個 operation。[Express app](../backend/src/app.ts) 集合 middleware 同 routes。
2. [Expense routes](../backend/src/modules/expenses/routes.ts) 驗證輸入，再交畀 [workflow](../backend/src/modules/expenses/workflow.ts)。
3. [SQL 層](../backend/src/database/sql.ts) 建立 process-local connection pool 同交易。[Queries](../backend/src/modules/expenses/queries.ts) 直接用 parameterized T-SQL。
4. [Relay](../backend/src/modules/outbox/relay.ts) 發布 outbox rows。[Worker consumer](../backend/src/workers/consumer.ts) 做外部副作用同保存 receipt。
5. [Learning Lab routes](../backend/src/modules/learning-lab/routes.ts) 提供受保護嘅檢查同模擬入口，前端用 [scenarios](../frontend/src/scenarios.ts) 組合真實 HTTP 請求。

用呢種結構可以由 API 問題一路查到 SQL 同 worker。代價係多咗幾個 processes 同持久狀態要監察。企業項目經常要應付批核已成功而異步操作暫時失敗，呢種拆法會有價值。當單一同步操作已滿足可靠性同 latency 要求，應先衡量引入 broker 同 worker 嘅成本。
