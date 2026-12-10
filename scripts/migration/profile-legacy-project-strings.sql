-- Read-only profile for the legacy Prisma SQLite database.
-- Run with: sqlite3 -readonly path/to/sanitized-custom.db < scripts/migration/profile-legacy-project-strings.sql
-- Reports counts only; does not emit project names, employee data, or other row contents.

SELECT 'EmployeeContract.project' AS source_field,
       COUNT(*) AS rows_total,
       COUNT(NULLIF(TRIM(project), '')) AS populated,
       COUNT(DISTINCT NULLIF(LOWER(TRIM(project)), '')) AS distinct_normalized
FROM EmployeeContract
UNION ALL
SELECT 'EmployeePositionHistory.project', COUNT(*),
       COUNT(NULLIF(TRIM(project), '')),
       COUNT(DISTINCT NULLIF(LOWER(TRIM(project)), ''))
FROM EmployeePositionHistory
UNION ALL
SELECT 'EmployeeProjectAssignment.project', COUNT(*),
       COUNT(NULLIF(TRIM(project), '')),
       COUNT(DISTINCT NULLIF(LOWER(TRIM(project)), ''))
FROM EmployeeProjectAssignment
UNION ALL
SELECT 'PayrollLineProjectAllocation.project', COUNT(*),
       COUNT(NULLIF(TRIM(project), '')),
       COUNT(DISTINCT NULLIF(LOWER(TRIM(project)), ''))
FROM PayrollLineProjectAllocation
UNION ALL
SELECT 'ContractorContract.projectName', COUNT(*),
       COUNT(NULLIF(TRIM(projectName), '')),
       COUNT(DISTINCT NULLIF(LOWER(TRIM(projectName)), ''))
FROM ContractorContract
UNION ALL
SELECT 'MachineryAssignment.projectName', COUNT(*),
       COUNT(NULLIF(TRIM(projectName), '')),
       COUNT(DISTINCT NULLIF(LOWER(TRIM(projectName)), ''))
FROM MachineryAssignment
UNION ALL
SELECT 'AssetLog.project', COUNT(*),
       COUNT(NULLIF(TRIM(project), '')),
       COUNT(DISTINCT NULLIF(LOWER(TRIM(project)), ''))
FROM AssetLog
UNION ALL
SELECT 'Warehouse.projectName', COUNT(*),
       COUNT(NULLIF(TRIM(projectName), '')),
       COUNT(DISTINCT NULLIF(LOWER(TRIM(projectName)), ''))
FROM Warehouse
UNION ALL
SELECT 'StockTransaction.projectId', COUNT(*),
       COUNT(NULLIF(TRIM(projectId), '')),
       COUNT(DISTINCT NULLIF(TRIM(projectId), ''))
FROM StockTransaction
UNION ALL
SELECT 'MachinerySupply.projectId', COUNT(*),
       COUNT(NULLIF(TRIM(projectId), '')),
       COUNT(DISTINCT NULLIF(TRIM(projectId), ''))
FROM MachinerySupply
ORDER BY source_field;

-- Check whether a legacy Project table exists. The uploaded snapshot did not
-- contain one; this query makes that structural assumption explicit.
SELECT name AS legacy_project_table
FROM sqlite_master
WHERE type = 'table' AND lower(name) = 'project';
