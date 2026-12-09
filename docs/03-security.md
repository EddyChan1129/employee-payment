# 03 · Authorization 同 security

| 概念 | 解決嘅問題同無保護時嘅結果 | 項目做法同閱讀位置 | 代價同企業用途 |
| --- | --- | --- | --- |
| Authentication | API 要知道邊個發出請求。只收一個 email 或 user ID 會畀人扮成另一個用戶。 | [session.ts](../backend/src/modules/auth/session.ts) 驗 JWT signature、expiry、issuer、audience，再由 `sub` 攞 identity。[password.ts](../backend/src/modules/auth/password.ts) 用 salted scrypt。 | JWT 驗證快，但 revoke 要考慮到期時間或額外 session state。生產環境通常接企業 identity provider。 |
| Role authorization | 已登入員工仍然可以手動 call Finance API。 | [workflow.ts](../backend/src/modules/expenses/workflow.ts) 按 action 檢查 SQL 讀到嘅現有角色。Admin 可以睇全局同跑 lab，轉狀態仍有獨立角色。 | 要測試 role matrix 同每條 API entry point。企業中可用最小角色分權同職務分離。 |
| Record-level scope 同 IDOR 防護 | 有相同角色嘅兩個員工仍只應睇到各自嘅開支。Manager 同樣只限分派畀自己嘅申請。 | [queries.ts](../backend/src/modules/expenses/queries.ts) 建立 parameterized scope，讀取同更新沿用 scope。[exports](../backend/src/modules/exports/service.ts) 由 owner 決定資料範圍，下載再驗 owner。 | 每條新查詢都要跟 scope，再用真實多帳戶測試。適合擁有者、分派人同部門級權限等業務規則。 |
| Least privilege 同 audit 防改 | App login 如果有 `db_owner`，任何錯誤 query 都可能改歷史或者 schema。 | [grants](../database/migrations/003-benchmark-and-grants.sql) 畀必要 table operations，同時明確 deny audit UPDATE、DELETE。App containers 唔帶 SA 密碼。 | Grant 要跟 migration 一齊 review。當安全政策需要進一步收窄時可拆開 API、relay 同 worker identities。 |

```mermaid
sequenceDiagram
  participant E as Employee A
  participant A as Express
  participant S as SQL Server
  E->>A: GET expense owned by Employee B
  A->>A: Verify bearer JWT
  A->>S: Read current actor by verified subject
  A->>S: SELECT WHERE id = @id AND employee_id = @viewer
  S-->>A: No scoped match
  A-->>E: 404
```

## 重現

用 Admin 開 Authorization tab，逐個跑兩位 employee、兩位 manager、employee 嘗試付款、失效 JWT 同 audit mutation 場景。兩位 manager 場景會用未獲分派同獲分派嘅 JWT 分別打同一 URL。`404` 代表喺呼叫者可見範圍搵唔到該筆記錄，`403` 表示角色或 SQL 權限拒絕。Invalid 同 expired JWT 會收到 `401`，UI transcript 會隱藏 token 值。可以用 `expense_app` 帳戶喺 CloudBeaver 驗證 SQL 權限，唔需要靠前端限制。

## Application scope 同 SQL Server Row-Level Security

Lab 喺 SQL statement 加入由 server identity 推導嘅 predicate，係 application-level scope。若直接用 app SQL login 連資料庫，呢層 predicate 只會喺經 API 跑 query 時生效。SQL Server RLS 用 `SECURITY POLICY` 同 predicate function 統一喺 database 層限制每個 query 或 write。多個 app 或報表工具共用同一 dataset 時，可用 RLS 集中強制 tenant 邊界。如果 app 共用 SQL login，需要設計可靠嘅 `SESSION_CONTEXT` 設定、connection pool lifecycle 同服務身份權限。業務層仲係需要獨立檢查可唔可以執行某個 action。 [Microsoft SQL Server RLS](https://learn.microsoft.com/sql/relational-databases/security/row-level-security)

簡化例子係先收到 `expenseId`，只用 `WHERE id = @id` 過濾，就會將 record scope 交畀 caller。正確做法係同時綁定由 JWT 驗證後取得嘅 `@viewer`，再用 `WHERE id = @id AND employee_id = @viewer`。唔好由 body 接收 `userId`、`role` 或者 assignment 來決定授權。
