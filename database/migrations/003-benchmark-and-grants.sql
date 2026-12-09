CREATE TABLE dbo.benchmark_expenses (
  id int NOT NULL PRIMARY KEY,
  department_id int NOT NULL CHECK (department_id BETWEEN 1 AND 20),
  submitted_at datetime2(3) NOT NULL,
  amount decimal(19,2) NOT NULL CHECK (amount > 0)
);
CREATE INDEX IX_benchmark_department_date
  ON dbo.benchmark_expenses (department_id, submitted_at DESC, id DESC) INCLUDE (amount);

GRANT SELECT ON dbo.roles TO expense_app;
GRANT SELECT ON dbo.users TO expense_app;
GRANT SELECT, INSERT ON dbo.expenses TO expense_app;
GRANT UPDATE ON dbo.expenses (status, updated_at) TO expense_app;
GRANT SELECT, INSERT ON dbo.expense_items TO expense_app;
GRANT SELECT, INSERT ON dbo.audit_logs TO expense_app;
DENY UPDATE, DELETE ON dbo.audit_logs TO expense_app;
GRANT SELECT, INSERT ON dbo.idempotency_keys TO expense_app;
GRANT SELECT, INSERT ON dbo.outbox_events TO expense_app;
GRANT UPDATE ON dbo.outbox_events (published_at) TO expense_app;
GRANT SELECT, INSERT ON dbo.processed_events TO expense_app;
GRANT SELECT, INSERT ON dbo.dead_letter_jobs TO expense_app;
GRANT UPDATE ON dbo.dead_letter_jobs (replayed_at) TO expense_app;
GRANT SELECT, INSERT ON dbo.export_jobs TO expense_app;
GRANT UPDATE ON dbo.export_jobs (status, completed_at, row_count) TO expense_app;
GRANT SELECT ON dbo.benchmark_expenses TO expense_app;
