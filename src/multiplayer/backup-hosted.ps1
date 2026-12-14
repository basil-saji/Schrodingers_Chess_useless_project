param(
  [Parameter(Mandatory)][ValidatePattern('^[a-z0-9]{20}$')][string]$ProjectRef,
  [string]$Cli = 'supabase'
)

$ErrorActionPreference = 'Stop'
$allowed = @('multiplayer_games', 'multiplayer_players', 'fair_rooms', 'fair_receipts', 'fair_rate', 'fair_settings')

function Read-Rows([string]$Sql) {
  $commandText = ($Sql -replace '\s+', ' ').Trim()
  $raw = & $Cli db query "--remote=$ProjectRef" --read-only --output json $commandText | Out-String
  if ($LASTEXITCODE -ne 0) { throw 'Supabase CLI read-only query failed.' }
  try { $rows = ConvertFrom-Json -InputObject $raw -AsHashtable -NoEnumerate }
  catch { throw 'Supabase CLI did not return readable backup JSON.' }
  if ($rows -is [System.Collections.IDictionary] -and $rows.Contains('rows')) { $rows = $rows.rows }
  if ($rows -isnot [System.Array]) { throw 'Supabase CLI returned an unexpected backup format.' }
  return ,$rows
}

$names = ($allowed | ForEach-Object { "'$_'" }) -join ','
$inventory = Read-Rows @"
select c.relname as name, c.relrowsecurity as rls, c.relforcerowsecurity as force_rls, c.relacl::text as acl
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on c.relnamespace = n.oid
where n.nspname = 'public' and c.relname in ($names) and c.relkind in ('r','p')
order by c.relname
"@
foreach ($entry in $inventory) {
  if ($entry.name -notin $allowed) { throw 'Unexpected table in scoped backup.' }
}

# One read-only statement gives all tables the same PostgreSQL snapshot.
$queries = foreach ($entry in $inventory) {
  $table = $entry.name
  "select '$table' as name, count(*) as row_count, coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) as rows from public.$table t"
}
$tables = if ($queries) { Read-Rows ($queries -join ' union all ') } else { @() }
$filename = "multiplayer-$ProjectRef-$([DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss'))-$([guid]::NewGuid().ToString('N').Substring(0,8)).json"
$directory = Join-Path $PSScriptRoot '.validation/backups'
[IO.Directory]::CreateDirectory($directory) | Out-Null
$path = Join-Path $directory $filename
$snapshot = @{ project = $ProjectRef; at = [DateTime]::UtcNow.ToString('o'); inventory = @($inventory); tables = @($tables) }
[IO.File]::WriteAllText($path, (ConvertTo-Json -InputObject $snapshot -Depth 100 -Compress))
try { $saved = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($path)) -AsHashtable }
catch { throw 'The backup file could not be reread.' }
if ($saved.project -ne $ProjectRef -or $saved.tables.Count -ne $inventory.Count) { throw 'Backup inventory verification failed.' }
foreach ($table in $saved.tables) {
  if ($table.name -notin $inventory.name -or $table.rows.Count -ne $table.row_count) {
    throw 'Backup row-count verification failed.'
  }
  Write-Output "$($table.name) $($table.row_count) rows"
}
Write-Output "Verified backup: $path"
Write-Output "SHA256: $((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash)"
