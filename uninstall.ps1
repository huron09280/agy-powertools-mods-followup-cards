param(
  [switch]$PurgeData
)
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
& (Join-Path $Root 'install.ps1') -Uninstall -PurgeData:$PurgeData
