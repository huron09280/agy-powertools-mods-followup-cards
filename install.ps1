param(
  [switch]$Uninstall,
  [switch]$PurgeData
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Mode = if ($Uninstall) { 'uninstall' } else { 'install' }
$Script = Join-Path $Root "scripts\$Mode.mjs"
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
$Runtime = $null
if ($NodeCmd) {
  $ok = & $NodeCmd.Source -p "Number(process.versions.node.split('.')[0])>22||(Number(process.versions.node.split('.')[0])===22&&Number(process.versions.node.split('.')[1])>=13)" 2>$null
  if ($ok -eq 'true') { $Runtime = $NodeCmd.Source }
}
if (-not $Runtime) {
  $Embedded = Join-Path ($env:ANTIGRAVITY_USER_DATA_DIR ? $env:ANTIGRAVITY_USER_DATA_DIR : (Join-Path $env:APPDATA 'Antigravity')) 'bin\agy-node.exe'
  if (Test-Path $Embedded) { $Runtime = $Embedded }
}
if (-not $Runtime) {
  throw 'Please install Node.js 22.13+ or start Antigravity first.'
}
$ExtraArgs = @()
if ($PurgeData) { $ExtraArgs += '--purge-data' }
& $Runtime $Script @ExtraArgs
