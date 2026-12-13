# Windows Full Gate wrapper. Keep this file ASCII (Windows PowerShell 5.1).
$root = Split-Path -Parent $PSScriptRoot
$python = Join-Path $root '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    Write-Host "Missing $python. See tests/TEST_SOP.md for the environment setup."
    exit 2
}
& $python -B (Join-Path $PSScriptRoot 'full_gate.py') @args
$code = $LASTEXITCODE
Write-Host "full_gate exit code: $code"
exit $code
