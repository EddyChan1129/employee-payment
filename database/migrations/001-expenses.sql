CREATE TABLE dbo.roles (
  code varchar(16) PRIMARY KEY,
  CONSTRAINT CK_roles_code CHECK (code IN ('Employee','Manager','Finance','Admin'))
);

CREATE TABLE dbo.users (
  id int IDENTITY PRIMARY KEY,
  email varchar(254) NOT NULL UNIQUE,
  name nvarchar(100) NOT NULL,
  password_hash varchar(161) NOT NULL,
  role varchar(16) NOT NULL REFERENCES dbo.roles(code),
  manager_id int NULL REFERENCES dbo.users(id),
  CONSTRAINT CK_users_manager CHECK (
    (role = 'Employee' AND manager_id IS NOT NULL AND manager_id <> id)
    OR (role <> 'Employee' AND manager_id IS NULL)
  )
);

CREATE TABLE dbo.expenses (
  id uniqueidentifier NOT NULL PRIMARY KEY DEFAULT NEWSEQUENTIALID(),
  employee_id int NOT NULL REFERENCES dbo.users(id),
  manager_id int NOT NULL REFERENCES dbo.users(id),
  title nvarchar(120) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'DRAFT',
  currency char(3) NOT NULL DEFAULT 'HKD' CHECK (currency = 'HKD'),
  total decimal(19,2) NOT NULL CHECK (total > 0),
  created_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  updated_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  version rowversion NOT NULL,
  CONSTRAINT CK_expenses_status CHECK (status IN ('DRAFT','PENDING_APPROVAL','APPROVED','REJECTED','PAID')),
  CONSTRAINT CK_expenses_assignees CHECK (employee_id <> manager_id)
);
CREATE INDEX IX_expenses_employee ON dbo.expenses (employee_id, created_at DESC, id DESC);
CREATE INDEX IX_expenses_manager ON dbo.expenses (manager_id, status, created_at DESC, id DESC);
CREATE INDEX IX_expenses_status ON dbo.expenses (status, created_at DESC, id DESC);

CREATE TABLE dbo.expense_items (
  id int IDENTITY PRIMARY KEY,
  expense_id uniqueidentifier NOT NULL REFERENCES dbo.expenses(id),
  description nvarchar(160) NOT NULL,
  amount decimal(19,2) NOT NULL CHECK (amount > 0)
);
CREATE INDEX IX_expense_items_expense ON dbo.expense_items (expense_id, id);

CREATE TABLE dbo.audit_logs (
  id bigint IDENTITY PRIMARY KEY,
  expense_id uniqueidentifier NOT NULL REFERENCES dbo.expenses(id),
  actor_id int NOT NULL REFERENCES dbo.users(id),
  from_status varchar(20) NULL,
  to_status varchar(20) NOT NULL,
  correlation_id uniqueidentifier NOT NULL,
  created_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_audit_transition CHECK (
    (from_status IS NULL AND to_status = 'DRAFT')
    OR (from_status IS NOT NULL AND (
      (from_status = 'DRAFT' AND to_status = 'PENDING_APPROVAL')
      OR (from_status = 'PENDING_APPROVAL' AND to_status IN ('APPROVED','REJECTED'))
      OR (from_status = 'APPROVED' AND to_status = 'PAID')
    ))
  )
);
CREATE INDEX IX_audit_expense ON dbo.audit_logs (expense_id, id DESC);
CREATE INDEX IX_audit_correlation ON dbo.audit_logs (correlation_id, id);
GO
CREATE TRIGGER dbo.tr_audit_append_only ON dbo.audit_logs
INSTEAD OF UPDATE, DELETE AS
BEGIN
  THROW 50001, 'Audit records are append-only.', 1;
END;
GO
CREATE TABLE dbo.idempotency_keys (
  user_id int NOT NULL REFERENCES dbo.users(id),
  operation varchar(20) NOT NULL CHECK (operation IN ('create', 'submit')),
  request_key varchar(100) COLLATE Latin1_General_100_BIN2 NOT NULL,
  payload_hash char(64) NOT NULL,
  response_json nvarchar(max) NOT NULL CHECK (ISJSON(response_json) = 1),
  expense_id uniqueidentifier NOT NULL REFERENCES dbo.expenses(id),
  created_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_idempotency_keys PRIMARY KEY (user_id, operation, request_key)
);
CREATE INDEX IX_idempotency_expense ON dbo.idempotency_keys (expense_id);
