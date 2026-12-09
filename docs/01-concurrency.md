# 01 · Concurrency 同 data consistency

| 概念 | 解決嘅問題同無保護時嘅結果 | 項目做法同閱讀位置 | 代價同企業用途 |
| --- | --- | --- | --- |
| ACID transaction、rollback | 如果狀態改咗而 audit 或 outbox 寫唔到，帳同歷史會對唔上。 | [workflow.ts](../backend/src/modules/expenses/workflow.ts) 喺同一條 SQL transaction 更新開支、加 audit 同 outbox。[sql.ts](../backend/src/database/sql.ts) 管理 commit 同 rollback。 | Transaction 行得越耐，其他寫入等得越耐。適合需要一齊成功或失敗嘅業務寫入。 |
| Idempotency | Client 等唔到回應重送，可能重複提交同記兩筆 audit。 | [idempotency.ts](../backend/src/modules/expenses/idempotency.ts) 用 SQL transaction lock、`(user_id, operation, request_key)` unique key 同 SHA-256 payload hash。完成後重播原有結果。 | 要保留回應同 key，並喺企業環境定義 retention 同 retry contract。適合支付、下單及會自動 retry 嘅 API。 |
| Optimistic locking | 兩個畫面都睇住可批開支，都以為自己可以更新。 | [queries.ts](../backend/src/modules/expenses/queries.ts) 喺同一條 `UPDATE` 加 `ROWVERSION`、前一狀態同 record scope。更新失敗回 409。 | Client 要重新讀同確認。適合少量碰撞但要防止 lost update 嘅 workflow。 |
| State machine | 只驗證輸入型別，已付款開支仍可能重新批核。 | [model.ts](../backend/src/modules/expenses/model.ts) 定義 action、角色同合法前後狀態，SQL audit constraint 亦限制 transition。 | 新增業務狀態時要更新規則同 migration。適合有明確生命周期嘅流程。 |
| Append-only audit | 如果應用程式可改舊記錄，出事故時難以信任歷史。 | [audit SQL](../database/migrations/001-expenses.sql) 嘅 trigger 會拒絕 mutation，[permissions migration](../database/migrations/003-benchmark-and-grants.sql) 另外限制 app login。 | 有高權限嘅 DBA 仍可改 schema，需要獨立權限同 retention 政策。適合有稽核要求嘅狀態轉移。 |

```mermaid
sequenceDiagram
  participant C as Employee client
  participant A as API
  participant S as SQL Server
  C->>A: POST submit with Idempotency-Key and version
  A->>S: Begin and lock user + operation + key
  alt Existing hash matches
    S-->>A: Stored response
  else First request for key
    A->>S: UPDATE matching version and state
    A->>S: INSERT audit and idempotency result
    A->>S: Commit
  end
  A-->>C: Same successful response for replays
```

## 重現

用 Admin 開 Learning Lab → Concurrency。Ten submissions 測試會實際同時發十個請求，睇成功回應、九次 replay 同一筆 submission audit。再用相同 key 配新 version，預期收到 `IDEMPOTENCY_CONFLICT`。雙經理場景用同一位獲分派嘅經理從兩個獨立 JWT session 批核，睇一個 200、一個 409。Rollback 場景喺寫完批核、audit、outbox 後先拋錯，然後睇 record status、version 同 outbox。Invalid transition 用有效 session 同最新 version 再提交一次。Audit mutation 場景會分別收到 UPDATE 同 DELETE 嘅 SQL error 229。

## SQL 對照

以下係簡化教學片段。實際 route 仲包括 assigned manager、原狀態、audit 同 outbox 寫入。

```sql
-- 有 race：讀完舊狀態之後，其他 transaction 可以先更新。
SELECT status FROM dbo.expenses WHERE id = @Id;
UPDATE dbo.expenses SET status = 'APPROVED' WHERE id = @Id;

-- 喺同一次寫入驗證睇到嘅狀態同版本。
UPDATE dbo.expenses SET status = 'APPROVED'
WHERE id = @Id AND status = 'PENDING_APPROVAL' AND version = @ExpectedVersion;
```

`ROWVERSION` 係 8-byte database counter，API 用 hex string 傳送，判斷用相等比較。回滾後唔應該依靠 counter 無間斷，亦唔應該將佢當成時間。金額只接受兩位小數嘅字串，用 `BigInt` 加總整數 cents，再由 SQL 轉成 `DECIMAL(19,2)`。如果用 JavaScript `number` 加 `0.1` 同 `0.2`，結果無法精確代表 `0.30`。另見 [unit tests](../tests/unit.test.ts)。
