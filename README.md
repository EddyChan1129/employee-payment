# Employee Expense Reimbursement Lab

呢個本機練習用 React、Express、SQL Server、Redis 同 BullMQ，由建立開支申請一路做到批核、付款同背景 CSV 匯出。用 Admin 帳戶開 Learning Lab，可以重現 concurrency、queue、authorization、SQL performance 同 observability 問題，再逐步對照 HTTP 回應同資料庫記錄。

## 啟動

喺專案目錄執行以下指令。首次需要下載 Docker images 同 npm packages，SQL Server 初始化亦需時。

```sh
docker compose up --build -d
docker compose ps -a
docker compose logs migrate
```

`migrate` 套用 SQL migrations、寫入 demo 帳戶同一筆待批開支，再填入 100,000 筆 benchmark 記錄。成功後會以 code 0 結束，其他 app containers 會繼續運作。Compose 有本機預設值。如需改設定，先將 [.env.example](.env.example) 複製成 `.env`。Demo 密碼喺新資料庫首次 seed 時設定，之後修改 `DEMO_PASSWORD` 唔會改現有帳戶。

Apple Silicon 嘅 Compose 會以 `linux/amd64` 跑 SQL Server 2022。Docker Desktop 用 Apple Virtualization Framework 時可以試開啟 Rosetta amd64 emulation。Microsoft 支援 x86-64 Linux host，Rosetta 同 QEMU 屬未受支援嘅 emulation。若 SQL Server 喺你嘅 Mac 啟動唔到，將整個 Compose 專案搬到 x86-64 Linux 會最直接。數據會留喺 named volumes，`docker compose down` 會保留資料。 [Microsoft SQL Server 容器指引](https://learn.microsoft.com/sql/linux/install-upgrade/quickstart-install-docker)

| 服務 | 本機地址 |
| --- | --- |
| React 前端 | [localhost:3000](http://localhost:3000/) |
| Express API | [localhost:4000/health/ready](http://localhost:4000/health/ready) |
| Swagger / OpenAPI | [localhost:4000/docs/](http://localhost:4000/docs/) · [OpenAPI JSON](http://localhost:4000/openapi.json) |
| SQL Server | `localhost:1433` |
| CloudBeaver | [localhost:8978](http://localhost:8978/) |
| Redis | `localhost:6379` |
| RedisInsight | [localhost:5540](http://localhost:5540/) |
| Bull Board | [localhost:4000/queues/](http://localhost:4000/queues/) |
| Mailpit | [localhost:8025](http://localhost:8025/) |

Published ports 綁定 `127.0.0.1`。Compose 預設開啟 `LAB_ENABLED=true`。將佢設成 `false` 再重建 containers，可以關閉 lab endpoints、故障注入 headers 同 Bull Board。Bull Board 喺 lab mode 係 read-only。真正嘅 API 操作仍需要 JWT 同相應權限。

## Demo 帳戶

所有帳戶預設密碼係 `ExpenseLab!2026`。Learning Lab 入面需要多個帳戶嘅 scenario 會請你輸入一次 demo 密碼，再經正常登入 endpoint 攞取獨立 session。

| 身份 | 登入 email | 權限 |
| --- | --- | --- |
| Employee A | `employee.a@example.test` | 自己嘅申請，由 Manager A 批核 |
| Employee B | `employee.b@example.test` | 自己嘅申請，由 Manager B 批核 |
| Manager A | `manager.a@example.test` | 批核或拒絕分派畀自己嘅申請 |
| Manager B | `manager.b@example.test` | 批核或拒絕分派畀自己嘅申請 |
| Finance | `finance@example.test` | 睇已批核同已付款嘅申請，記錄付款 |
| Admin | `admin@example.test` | 睇全局記錄、跑 Learning Lab、睇 metrics |

## 連接資料庫及 Redis

| 設定 | SQL Server |
| --- | --- |
| 本機 SQL client | host `127.0.0.1`，port `1433` |
| CloudBeaver 入面嘅 SQL host | `sqlserver`，port `1433` |
| Database | `ExpenseLab` |
| App login | `expense_app` / `ExpenseLabApp!2026` |
| Migration 同執行計劃練習 | `sa` / `ExpenseLabSa!2026` |
| TLS | Encrypt 開啟，信任本機自簽 server certificate |

第一次開 CloudBeaver，要先喺設定精靈建立 CloudBeaver 管理員帳戶。如果見到 `Server configuration time has expired`，喺專案目錄執行 `docker compose restart cloudbeaver`，等幾秒再重新載入頁面，然後完成首次設定。

建立 SQL Server 連線時，填上面嘅 Docker host、database 同 login。若 driver 要輸入連線 URL，可用 `jdbc:sqlserver://sqlserver:1433;databaseName=ExpenseLab;encrypt=true;trustServerCertificate=true`。平時用 app 帳戶睇表，做 [query plan 練習](database/benchmark-plans.sql) 先用 `sa`。RedisInsight 新增 standalone Redis，host `redis`、port `6379`、冇密碼。Mailpit 已經接駁 worker，SMTP 走 Compose 內部 network，郵件會喺 Mailpit UI 出現。

## 測試同開發

```sh
npm ci
npm run typecheck
npm test
npm run test:integration
npm run build
```

Unit 同 Supertest HTTP tests 可以獨立執行。Integration tests 需要完整 Compose stack、預設 `LAB_ENABLED=true` 同可登入嘅 demo 帳戶，會新增測試開支、outbox events、queue jobs 同 Mailpit 郵件。API 預設 `http://127.0.0.1:4000`，可用 `API_URL` 改。若 seed 時改過 demo 密碼，跑 integration tests 時用 `DEMO_PASSWORD` 環境變數提供同一個值。

用下列指令可以重新檢查現有 migrations 同 seed 資料。兩者可以重跑，現有 demo 開支同用戶會保留。

```sh
docker compose run --rm migrate
docker compose exec sqlserver sh -c '/opt/mssql-tools18/bin/sqlcmd -S localhost -U sa -P "$MSSQL_SA_PASSWORD" -C -d ExpenseLab -Q "SELECT COUNT(*) AS benchmark_rows FROM dbo.benchmark_expenses" -b'
```

## 建議閱讀次序

1. [系統架構、流程同 ER diagram](docs/00-architecture.md)，然後睇 [Compose](docker-compose.yml) 同 [migrations](database/migrations)。
2. [Concurrency](docs/01-concurrency.md)，由 [expense workflow](backend/src/modules/expenses/workflow.ts) 跟到 [idempotency](backend/src/modules/expenses/idempotency.ts) 同 SQL。
3. [Async processing](docs/02-async-processing.md)，由 [relay](backend/src/modules/outbox/relay.ts) 跟到 [consumer](backend/src/workers/consumer.ts)。
4. [Security](docs/03-security.md)，跟 [session 驗證](backend/src/modules/auth/session.ts) 同 [expense scope](backend/src/modules/expenses/queries.ts)。
5. [Database performance](docs/04-database-performance.md)，對照 [benchmark queries](backend/src/modules/learning-lab/performance.ts) 同 [streaming export](backend/src/modules/exports/service.ts)。
6. [Observability](docs/05-observability.md)，用 [trace](backend/src/observability/trace.ts) 同 [metrics](backend/src/observability/metrics.ts) 追一次批核。
7. [Integration tests](tests/integration.test.ts)，將每條 invariant 同實際 HTTP、SQL、queue 結果對埋。
