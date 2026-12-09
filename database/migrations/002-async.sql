CREATE TABLE dbo.export_jobs (
  id uniqueidentifier PRIMARY KEY,
  owner_id int NOT NULL REFERENCES dbo.users(id),
  status varchar(12) NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','COMPLETE','FAILED')),
  created_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  completed_at datetime2(3) NULL,
  row_count int NULL CHECK (row_count >= 0)
);
CREATE INDEX IX_exports_owner ON dbo.export_jobs (owner_id, created_at DESC);

CREATE TABLE dbo.outbox_events (
  id uniqueidentifier PRIMARY KEY,
  kind varchar(24) NOT NULL CHECK (kind IN ('approval.email','report.export','lab.email')),
  expense_id uniqueidentifier NULL REFERENCES dbo.expenses(id),
  export_id uniqueidentifier NULL REFERENCES dbo.export_jobs(id),
  correlation_id uniqueidentifier NOT NULL,
  force_failure bit NOT NULL DEFAULT 0,
  created_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  published_at datetime2(3) NULL,
  CONSTRAINT CK_outbox_subject CHECK (
    (kind = 'approval.email' AND expense_id IS NOT NULL AND export_id IS NULL)
    OR (kind = 'report.export' AND expense_id IS NULL AND export_id IS NOT NULL)
    OR (kind = 'lab.email' AND expense_id IS NULL AND export_id IS NULL)
  )
);
CREATE UNIQUE INDEX UX_outbox_approval ON dbo.outbox_events(expense_id) WHERE expense_id IS NOT NULL;
CREATE UNIQUE INDEX UX_outbox_export ON dbo.outbox_events(export_id) WHERE export_id IS NOT NULL;
CREATE INDEX IX_outbox_pending ON dbo.outbox_events (created_at, id) WHERE published_at IS NULL;
CREATE INDEX IX_outbox_correlation ON dbo.outbox_events(correlation_id);

CREATE TABLE dbo.processed_events (
  event_id uniqueidentifier PRIMARY KEY REFERENCES dbo.outbox_events(id),
  processed_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  duration_ms int NOT NULL CHECK (duration_ms >= 0)
);

CREATE TABLE dbo.dead_letter_jobs (
  id int IDENTITY PRIMARY KEY,
  event_id uniqueidentifier NOT NULL REFERENCES dbo.outbox_events(id),
  queue_job_id varchar(100) NOT NULL,
  failed_epoch_ms bigint NOT NULL CHECK (failed_epoch_ms > 0),
  attempts int NOT NULL CHECK (attempts > 0),
  reason varchar(120) NOT NULL,
  created_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  replayed_at datetime2(3) NULL,
  CONSTRAINT UQ_dead_letter_attempt UNIQUE (queue_job_id, failed_epoch_ms)
);
CREATE INDEX IX_dead_letter_event ON dbo.dead_letter_jobs(event_id, id DESC);
