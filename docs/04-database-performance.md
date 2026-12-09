# 04 · Database performance

SQL Server 嘅數據分佈、統計、query plan 同 cache 會影響結果。Performance Lab 每次執行真實 query，回傳 request duration、`SET STATISTICS IO` logical reads、row count 同 SQL 文字。CSV 測試仲會採樣 process heap 同 RSS。用 [SQL plan script](../database/benchmark-plans.sql) 可以喺 CloudBeaver 以 inspection login 睇實際執行計劃 XML。Lab API 帳戶冇獲授 `SHOWPLAN`。

| 概念 | 解決嘅問題同無保護時嘅結果 | 項目做法同閱讀位置 | 代價同企業用途 |
| --- | --- | --- | --- |
| Composite index | 查詢只返少量 rows，但 scan 同 sort 讀咗好多 pages。 | [migration](../database/migrations/003-benchmark-and-grants.sql) 索引用 `department_id, submitted_at DESC, id DESC`，並 include amount。Lab 用固定 `INDEX(0)` hint 模擬 base scan，唔會改業務表。 | 改入數據要維護 index，佔 storage。適合常用而且有可預測 filter 同 order 嘅查詢。 |
| SARGable filter | 對 index column 每行套 function 會限制 optimizer 能否 seek。 | [performance.ts](../backend/src/modules/learning-lab/performance.ts) 比較 `DATEDIFF(day, @day, submitted_at) = 0` 同半開日期範圍。 | Query 正確性同 timezone 仍然要對齊。適合從 date/time、字串同 range 查詢減少讀取。 |
| OFFSET 與 keyset | 越深嘅 OFFSET 要跳過越多 rows。Keyset 只用上頁尾做進度。 | 同一 prototype 選第 3,500 行做比較起點，sort tuple 用 `(submitted_at, id)`。Cursor 係兩個值嘅 Base64URL JSON，有 schema 驗證。 | OFFSET 方便直跳頁數。Keyset 適合逐頁翻，但 ordering columns 若改動，仍可漏讀或者再讀。 |
| Buffered 與 streaming | 一次過讀大量 rows 同建立 CSV 會抬高 heap，容易觸發 GC。 | [csv.ts](../backend/src/modules/exports/csv.ts) 以 stream pipeline 承接 SQL rows。[service.ts](../backend/src/modules/exports/service.ts) 寫入暫存檔後 rename，成功先改狀態。 | Streaming 保留 DB connection 較耐，慢 client 或 sink 會令吞吐降低。小報表可用 buffered。 |
| Connection pooling | 每次 request 都開新連線，重複 TLS 同登入 handshake。 | [sql.ts](../backend/src/database/sql.ts) 每個 process 共用 bounded pool。Lab 實測五對 pooled / fresh connection round trips。 | 多 process 加埋要計 aggregate connections。設得太小會排隊，太大會令 SQL Server 受壓。 |

## 重現

1. 用 Admin 開 Database performance tab，跑 Index、DATEDIFF 同 Pagination，對照 equivalent rows、logical reads 同 duration。Logical reads 係 buffer page access，可以受 plan 影響，同 physical disk reads 係兩個指標。
2. 跑 Buffered/streaming，確認兩種都讀晒 100,000 行而 CSV byte count 相同。比較各自嘅 baseline 同 peak，記住呢個係同一個 Node process，GC、其他 requests 同測試先後次序都會影響上限。
3. 跑 Connection pooling，睇五次 raw timings 同 pool `size`、`borrowed`、`pending`。數據唔會直接證明某個 threshold 適合任何企業 workload。
4. 去 Export Reports 學實際背景 workflow。等狀態變 Complete 再下載，換另一帳戶直接請求相同 report ID 會收到 404。
5. 用 [benchmark seed](../database/seeds/002-benchmark.sql) 重建缺少嘅 benchmark rows。要試 index DDL，只操作 `dbo.benchmark_expenses`。

```mermaid
sequenceDiagram
  participant C as Browser
  participant A as API
  participant S as SQL Server
  participant W as Worker
  participant F as Shared export volume
  C->>A: Request a CSV
  A->>S: Commit export job and outbox event
  A-->>C: HTTP 202
  W->>S: Stream scoped rows in batches
  S-->>W: Pause when backpressure reaches the driver
  W->>F: Write temporary file and rename
  W->>S: Commit completion and processing receipt
  C->>A: Download as report owner
  A->>F: Stream completed file
```

將 `DATEDIFF` 套喺每個 `submitted_at` 係容易理解但可能唔易 seek 嘅例子。半開區間 `submitted_at >= @day AND submitted_at < DATEADD(day, 1, @day)` 可以涵蓋同一日嘅 fractional time，同時保留 index range seek 嘅機會。一定要對照實際執行計劃。同樣地，深頁 keyset benchmark 喺正式比較前先搵同一頁嘅 anchor；企業用家由上一頁自然取得 cursor。
