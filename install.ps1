param(
  [switch]$Uninstall,
  [switch]$PurgeData
)
$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Mode = if ($Uninstall) { 'uninstall' } else { 'install' }
$Script = Join-Path $Root "scripts\$Mode.mjs"
$VersionCheck = "Number(process.versions.node.split('.')[0])>22||(Number(process.versions.node.split('.')[0])===22&&Number(process.versions.node.split('.')[1])>=13)"

function Test-NodeRuntime {
  param([string]$Candidate)
  if (-not $Candidate -or -not (Test-Path $Candidate)) { return $false }
  try {
    $ok = & $Candidate -p $VersionCheck 2>$null
    return ($ok -eq 'true')
  } catch {
    return $false
  }
}

$Runtime = $null
$NodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($NodeCmd -and (Test-NodeRuntime $NodeCmd.Source)) {
  $Runtime = $NodeCmd.Source
}
if (-not $Runtime) {
  if ($env:ANTIGRAVITY_USER_DATA_DIR) {
    $UserDataDir = $env:ANTIGRAVITY_USER_DATA_DIR
  } else {
    $UserDataDir = Join-Path $env:APPDATA 'Antigravity'
  }
  $EmbeddedCandidates = @(
    (Join-Path $UserDataDir 'bin\agy-node.exe'),
    (Join-Path $UserDataDir 'bin\agy-node.cmd')
  )
  foreach ($cand in $EmbeddedCandidates) {
    if (Test-NodeRuntime $cand) {
      $Runtime = $cand
      break
    }
  }
}
if (-not $Runtime) {
  throw 'Please install Node.js 22.13+ or start Antigravity first.'
}
$ExtraArgs = @()
if ($PurgeData) { $ExtraArgs += '--purge-data' }
& $Runtime $Script @ExtraArgs
