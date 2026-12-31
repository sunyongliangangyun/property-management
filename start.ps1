$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
# 系统 Node 过旧时，仅在本次进程使用 Codex 自带运行时，不修改系统 PATH。
$nodePath = (Get-Command node -ErrorAction SilentlyContinue).Source
if ($nodePath) { $nodeVersion = (& $nodePath --version); $major = [int]($nodeVersion.TrimStart('v').Split('.')[0]) } else { $major = 0 }
if ($major -lt 24) {
    $bundled = Join-Path $env:USERPROFILE '.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
    if (-not (Test-Path -LiteralPath $bundled)) { throw 'Install Node.js 24 LTS before running this script.' }
    $nodePath = $bundled
}
$env:PATH = (Split-Path -Parent $nodePath) + ';' + $env:PATH
$npmCommand = (Get-Command npm.cmd).Source
$npmCli = Join-Path (Split-Path -Parent $npmCommand) 'node_modules\npm\bin\npm-cli.js'
if (-not (Test-Path -LiteralPath $npmCli)) { throw 'npm not found. Install Node.js with npm.' }
if (-not (Test-Path -LiteralPath 'apps\api\.env')) {
    $randomBytes = New-Object byte[] 48
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    $rng.GetBytes($randomBytes)
    $rng.Dispose()
    $secret = [Convert]::ToBase64String($randomBytes)
    $config = "PORT=3000`nDATABASE_MODE=sqlite`nSQLITE_PATH=./data/demo.sqlite`nDEMO_MODE=true`nJWT_SECRET=$secret`nCORS_ORIGIN=http://localhost:5173,http://127.0.0.1:5173`n"
    [IO.File]::WriteAllText((Join-Path $PSScriptRoot 'apps\api\.env'), $config, [Text.UTF8Encoding]::new($false))
}
if (-not (Test-Path -LiteralPath 'node_modules')) {
    & $nodePath $npmCli ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
}
Write-Host 'Open http://localhost:5173 - press Ctrl+C to stop.'
& $nodePath $npmCli run dev
exit $LASTEXITCODE
