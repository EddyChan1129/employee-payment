# 02 · Async processing 同 decoupling

| 概念 | 解決嘅問題同無保護時嘅結果 | 項目做法同閱讀位置 | 代價同企業用途 |
| --- | --- | --- | --- |
| 同步批核、異步通知 | SMTP 慢或壞時，將寄信放喺 HTTP 路徑會拖慢或者阻止批核。 | [workflow.ts](../backend/src/modules/expenses/workflow.ts) 只等 SQL commit。[worker.ts](../backend/src/workers/worker.ts) 獨立接 job。 | 需要顯示最終狀態同排隊情況。適合暫時可以等嘅郵件、報表同外部整合。 |
| Transactional outbox | Commit 之後先 enqueue，中間 crash 會漏通知。先 enqueue 再 commit，worker 可以見到未成立嘅批核。 | [relay.ts](../backend/src/modules/outbox/relay.ts) 只見已 commit event，用 SQL row lock claim，再用 event UUID 做 BullMQ job ID。 | Polling 帶來延遲同額外 SQL load。高吞吐系統可以考慮 lease、CDC 或 broker 發布批次。 |
| Exponential backoff 同 jitter | 大量 job 同時 retry 會令依賴服務更難恢復。 | [expense-queue.ts](../backend/src/queues/expense-queue.ts) 配置最多四次嘗試，由 1.8 秒 exponential backoff 起步，加 0.4 jitter。UI 讀 BullMQ delayed sorted set 嘅實際到期分數。 | 暫時故障適合重試，長期配置錯要診斷。讀 delayed score 依賴 lockfile 入面嘅 BullMQ 版本，升級要重跑 integration test。 |
| At-least-once 同 consumer idempotency | Job lock 過期、relay 重送同人工 replay 都可能令同一 event 入到 worker 多次。 | [consumer.ts](../backend/src/workers/consumer.ts) 以 event ID 鎖住同一 transaction，再檢查唯一嘅 SQL receipt。 | SQL lock 會跨 SMTP call，適合小流量教學。高吞吐可用較短 lease 同外部供應商 idempotency token。 |
| Dead-letter 同 replay | 重試用完而冇記錄，操作員難以追失敗同重送。 | [dead-letters.ts](../backend/src/modules/outbox/dead-letters.ts) 將 BullMQ failed job reconcile 到 SQL，再用穩定 replay ID 回到原本 queue。 | 每三秒重讀 retained failures 只適用於小 lab。生產要有增量 reconcile、retention 同操作授權。 |

```mermaid
sequenceDiagram
  participant A as API
  participant S as SQL
  participant R as Relay
  participant Q as BullMQ
  participant W as Worker
  participant M as Mailpit
  A->>S: Commit approval, audit, and outbox event
  A-->>A: Return HTTP 200
  R->>S: Lock pending event
  R->>Q: Add using event UUID
  alt Crash before marking
    R--xS: Disconnect rolls SQL transaction back
    R->>Q: Restart and add same UUID
    Q-->>R: Existing job retained
  end
  R->>S: Mark published and commit
  Q->>W: Deliver event
  W->>S: Lock event and check receipt
  W->>M: Send SMTP message
  W->>S: Commit processing receipt
```

## 重現

喺 Async processing 揀 Force email failure，實際會喺 worker 寄信前注入暫時故障，UI 顯示 state、attempts 同 next retry time。Stop / restart 場景會關閉 worker 嘅 BullMQ consumer，保留 supervisor 同 Redis，再重新建立 consumer。Publish duplicates 場景會以兩個額外 job ID 刻意繞過 broker ID deduplication 去測 SQL receipt。Crash 場景會真實退出 relay process，由 Compose restart policy 重啟。Replay 場景保留原本 failed job，再建立一個新 replay job。Batch 場景寫入 100 筆 outbox events，可以比較前、中、後 backlog。

BullMQ 嘅 failed set 係原 queue 嘅終止狀態，保留 attempts 同 error。獨立 dead-letter queue 可以有另一組 consumers、隔離原 queue 同設不同 retention。呢個 lab 用 SQL dead-letter ledger 承擔長期檢查同 replay，實際重送仍然入原 queue。Relay crash recovery 依靠 Redis AOF 同保留 job ID。Redis 資料整體遺失時，已標 published 嘅事件需要額外 reconcile。大量真實 workload 亦需要 job 與 SQL 運作記錄嘅清理策略。

## 外部 side effect

一個容易出錯嘅做法係先將 event 標 processed 再 send mail，兩步中間 crash 會永久漏寄。呢個 lab 改成 SMTP accept 之後先 commit SQL receipt，worker 再收到 event 可以靠 receipt skip。如果 SMTP 已 accept 而 SQL commit 未成功，重送仍可能寄多封。固定 `Message-ID` 方便追查，SMTP provider 可以照樣接受相同 Message-ID。支援 idempotency key 嘅外部服務可用 event ID 作契約，仲要驗證供應商保存 key 嘅時限同行為。 [BullMQ retry 文件](https://docs.bullmq.io/guide/retrying-failing-jobs)
