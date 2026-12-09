-- Manually run in CloudBeaver (sa, ExpenseLab). Toggle the XML setting in the same SQL session.
SET STATISTICS IO ON;
SET STATISTICS XML ON;

DECLARE @day date = '2024-06-01';
DECLARE @department int = 7;
SELECT id, department_id, submitted_at, amount
FROM dbo.benchmark_expenses WITH (INDEX(0))
WHERE department_id = @department AND submitted_at >= @day AND submitted_at < DATEADD(day, 1, @day)
ORDER BY submitted_at DESC, id DESC;

SELECT id, department_id, submitted_at, amount
FROM dbo.benchmark_expenses
WHERE department_id = @department AND DATEDIFF(day, @day, submitted_at) = 0
ORDER BY submitted_at DESC, id DESC;

SELECT id, department_id, submitted_at, amount
FROM dbo.benchmark_expenses
WHERE department_id = @department AND submitted_at >= @day AND submitted_at < DATEADD(day, 1, @day)
ORDER BY submitted_at DESC, id DESC;

DECLARE @anchorDate datetime2(3), @anchorId int;
SELECT @anchorDate = submitted_at, @anchorId = id FROM dbo.benchmark_expenses
WHERE department_id = @department ORDER BY submitted_at DESC, id DESC OFFSET 3499 ROWS FETCH NEXT 1 ROW ONLY;

SELECT id, department_id, submitted_at, amount FROM dbo.benchmark_expenses
WHERE department_id = @department ORDER BY submitted_at DESC, id DESC OFFSET 3500 ROWS FETCH NEXT 30 ROWS ONLY;

SELECT TOP (30) id, department_id, submitted_at, amount FROM dbo.benchmark_expenses
WHERE department_id = @department AND (submitted_at < @anchorDate OR (submitted_at = @anchorDate AND id < @anchorId))
ORDER BY submitted_at DESC, id DESC;

SET STATISTICS XML OFF;
SET STATISTICS IO OFF;
