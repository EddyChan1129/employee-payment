SET XACT_ABORT ON;
BEGIN TRANSACTION;
IF (SELECT COUNT(*) FROM dbo.benchmark_expenses WITH (TABLOCKX, HOLDLOCK)) <> 100000
BEGIN
  ;WITH digits(n) AS (SELECT n FROM (VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9)) d(n)),
  numbers(n) AS (
    SELECT 1 + a.n + 10*b.n + 100*c.n + 1000*d.n + 10000*e.n
    FROM digits a CROSS JOIN digits b CROSS JOIN digits c CROSS JOIN digits d CROSS JOIN digits e
  )
  INSERT dbo.benchmark_expenses (id, department_id, submitted_at, amount)
  SELECT n, 1 + n % 20, DATEADD(minute, (n % 8760) * 60, CONVERT(datetime2(3), '2024-01-01')),
         CONVERT(decimal(19,2), (n % 45000 + 1) / 100.0)
  FROM numbers WHERE NOT EXISTS (SELECT 1 FROM dbo.benchmark_expenses b WHERE b.id = n);
END;
COMMIT TRANSACTION;
