SET XACT_ABORT ON;
BEGIN TRANSACTION;
INSERT dbo.roles (code)
SELECT source.code FROM (VALUES ('Employee'),('Manager'),('Finance'),('Admin')) source(code)
WHERE NOT EXISTS (SELECT 1 FROM dbo.roles r WHERE r.code = source.code);

INSERT dbo.users (email, name, password_hash, role)
SELECT source.email, source.name, @passwordHash, source.role
FROM (VALUES ('manager.a@example.test', N'Maya Manager', 'Manager'),
             ('manager.b@example.test', N'Morgan Manager', 'Manager'),
             ('finance@example.test', N'Finley Finance', 'Finance'),
             ('admin@example.test', N'Alex Admin', 'Admin')) source(email, name, role)
WHERE NOT EXISTS (SELECT 1 FROM dbo.users u WHERE u.email = source.email);

INSERT dbo.users (email, name, password_hash, role, manager_id)
SELECT source.email, source.name, @passwordHash, 'Employee', manager.id
FROM (VALUES ('employee.a@example.test', N'Avery Employee', 'manager.a@example.test'),
             ('employee.b@example.test', N'Blair Employee', 'manager.b@example.test')) source(email, name, manager_email)
JOIN dbo.users manager ON manager.email = source.manager_email
WHERE NOT EXISTS (SELECT 1 FROM dbo.users u WHERE u.email = source.email);

DECLARE @employee int = (SELECT id FROM dbo.users WHERE email = 'employee.a@example.test');
DECLARE @manager int = (SELECT manager_id FROM dbo.users WHERE id = @employee);
DECLARE @expense uniqueidentifier = 'bdfda125-71b6-4ad8-bc50-022c53a835a9';
IF NOT EXISTS (SELECT 1 FROM dbo.expenses WHERE id = @expense)
BEGIN
  INSERT dbo.expenses (id, employee_id, manager_id, title, total, status)
  VALUES (@expense, @employee, @manager, N'Demo transport reimbursement', 28.50, 'PENDING_APPROVAL');
  INSERT dbo.expense_items (expense_id, description, amount) VALUES (@expense, N'Client visit train fare', 28.50);
  INSERT dbo.audit_logs (expense_id, actor_id, from_status, to_status, correlation_id)
  VALUES (@expense, @employee, NULL, 'DRAFT', NEWID()),
         (@expense, @employee, 'DRAFT', 'PENDING_APPROVAL', NEWID());
END;
COMMIT TRANSACTION;
