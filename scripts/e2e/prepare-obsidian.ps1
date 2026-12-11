param(
  [Parameter(Mandatory)] [ValidatePattern('^\d+\.\d+\.\d+$')] [string] $Version,
  [Parameter(Mandatory)] [ValidatePattern('^[a-f0-9]{64}$')] [string] $InstallerSha256,
  [Parameter(Mandatory)] [ValidatePattern('^[a-f0-9]{64}$')] [string] $ArchiveSha256
)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true

if (!$env:GITHUB_WORKSPACE -or !$env:GITHUB_ENV) {
  throw 'Obsidian preparation requires GITHUB_WORKSPACE and GITHUB_ENV.'
}

$taskCache = Join-Path $env:GITHUB_WORKSPACE ".cache/obsidian/$Version"
$taskRuntime = Join-Path $env:GITHUB_WORKSPACE '.test-runtime'
New-Item -ItemType Directory -Force -Path $taskCache, $taskRuntime | Out-Null

$installerName = "Obsidian-$Version.exe"
$archiveName = "obsidian-$Version.asar"
$taskAssets = @{
  $installerName = $InstallerSha256
  "$archiveName.gz" = $ArchiveSha256
}

foreach ($taskAsset in $taskAssets.GetEnumerator()) {
  $taskPath = Join-Path $taskCache $taskAsset.Key
  if (!(Test-Path -LiteralPath $taskPath) -or (Get-FileHash -LiteralPath $taskPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $taskAsset.Value) {
    Invoke-WebRequest -Uri "https://github.com/obsidianmd/obsidian-releases/releases/download/v$Version/$($taskAsset.Key)" -OutFile $taskPath
  }
  if ((Get-FileHash -LiteralPath $taskPath -Algorithm SHA256).Hash.ToLowerInvariant() -cne $taskAsset.Value) {
    throw "Obsidian asset checksum mismatch: $($taskAsset.Key)"
  }
}

$taskInstall = Join-Path $taskRuntime "obsidian-install-$Version"
$taskInstaller = Start-Process -FilePath (Join-Path $taskCache $installerName) -ArgumentList '/S', "/D=$taskInstall" -WindowStyle Hidden -Wait -PassThru
if ($taskInstaller.ExitCode -ne 0) {
  throw "Obsidian installer failed: $($taskInstaller.ExitCode)"
}

$taskExecutable = Join-Path $taskInstall 'Obsidian.exe'
if (!(Test-Path -LiteralPath $taskExecutable)) {
  throw 'Obsidian executable is missing.'
}

$taskArchive = Join-Path $taskRuntime $archiveName
$taskInput = [IO.Compression.GZipStream]::new([IO.File]::OpenRead((Join-Path $taskCache "$archiveName.gz")), [IO.Compression.CompressionMode]::Decompress)
try {
  $taskOutput = [IO.File]::Create($taskArchive)
  try {
    $taskInput.CopyTo($taskOutput)
  } finally {
    $taskOutput.Dispose()
  }
} finally {
  $taskInput.Dispose()
}

"OBSIDIAN_EXECUTABLE=$taskExecutable" >> $env:GITHUB_ENV
"OBSIDIAN_ARCHIVE=$taskArchive" >> $env:GITHUB_ENV
