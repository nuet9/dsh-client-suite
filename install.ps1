#requires -Version 5.1
[CmdletBinding()]
param([string]$PackagePath, [string]$InstallDirectory = $env:STUDIO_DEPLOY_DIR)

$ErrorActionPreference = 'Stop'
$tag = 'v2026.12.28'
$assetName = 'DeepSeek-Harness-Studio-0.4.0-rc.1-Windows-x64.zip'
$assetSize = [long]966985461
$assetHash = 'b078efbd409a20faa3471d0356c932cc2f0e8f6ba7028a17f24cb3bc1cb96261'
$assetUrl = "https://github.com/nuet9/dsh-client-suite/releases/download/$tag/$assetName"
$files = @'
{
  "Check.cmd": "e6cb74cf7541a9f202544769308a1d53ffab2a9ed9f8eff9fb2444e7bd3d24c1",
  "kit/boot.cjs": "c50cda272e89546a1b05c77ad4bf719dc816fadc70d5acaf3e403e6c0f5dd094",
  "kit/checks.json": "46a3220fc08fa7ad64740c84ee0ac2f5ab36df4b866b567291cf9f34365263e1",
  "kit/desktop.json": "9c6ce461c1710838b81d5509519e130b0ffa5ee3049082ef682f9a8910c299a0",
  "kit/desktop.zip": "b6be782a10f140652bf55f9baf48311e3e8b3e8c5960f03bcbbca459373b531a",
  "kit/inventory.json": "fab1181877fd75f9754e00f310ef074822b82581fda719780b0e97cf9b95fa4e",
  "kit/node.exe": "86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6",
  "kit/probe.mjs": "ed3e1796c2b6cd31a03e02ef869dba9664a21ff6f2a0bdb0646439b9921ccfae",
  "kit/profile.json": "ed6fe4010af554586ff93b59e1fb00c0a9d50de39db681a549095b9e78485c60",
  "kit/profile.zip": "a34a846b5fa43a2f347b978bdf49aa23fb102164fade10d814647a02f122b731",
  "kit/tools.json": "96e5df39f39d77385048f7dfd5fa97f095e26e6e5799e5b56cf2689b55e621e0",
  "kit/tools.zip": "6e177d058e7ddf4e1a628ebb4d1f7011a1c292cade4405f44db6db1669fcec8d",
  "kit/vendor.json": "91d84e833ccc4d8c90a45fba11e227feb477ad6249ced2e6f9e248930de3329f",
  "kit/vendor.zip": "012fdadcb8319fecd743e598a1fa745922463564dd5e4741b7089549bee1ab0c",
  "LICENSE-DeepSeek.txt": "ebb4f09972aee8608be255debaf78451a68e95c290f55c240dec2ecfa16ea6be",
  "OpenData.cmd": "8525af89a1388fea990840cd375e386c34101b6959b8d26b533fd87091147424",
  "Settings.cmd": "eed13bf3c4bc175b8284fcdd74317ce7dc8b649a4c3f192af5cd3edab52b09e4",
  "Start.cmd": "f1afcc39c468adaf661398f49b370b99733754670af06fa0000047b9c867a365",
  "\u5148\u8bfb\u6211.txt": "d7f1c03685b535f43068d7830e725790db1b76a5f9c5372707d4e881f01b48ef",
  "\u7ec4\u4ef6\u6e05\u5355.txt": "7ba55febb1f3edf037bef36552d82ebceb81bf020c58a0693e909ce2102bf6a0",
  "kit/electron-check.py": "601aab841ca5df612f188310275929621a5234f4ebf707a1ef3ab2c6533c6dd2",
  "kit/electron-check.cjs": "ff66996959c34589429f19435b7b5cc3be695f6071dc2035f37560739161e9ab"
}
'@ | ConvertFrom-Json

function Test-Package([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { return $false }
    if ((Get-Item -LiteralPath $Path).Length -ne $assetSize) { return $false }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $assetHash
}

function Test-Media([string]$Directory) {
    if (-not [IO.Directory]::Exists($Directory)) { return $false }
    foreach ($file in $files.PSObject.Properties) {
        $path = Join-Path $Directory $file.Name
        if (-not [IO.File]::Exists($path)) { return $false }
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $file.Value) { return $false }
    }
    return $true
}

function Receive-Package([string]$Path) {
    if (Test-Package $Path) { return }
    if ([IO.File]::Exists($Path) -and (Get-Item -LiteralPath $Path).Length -ge $assetSize) {
        [IO.File]::Move($Path, $Path + '.invalid-' + [guid]::NewGuid().ToString('N'))
    }
    Write-Host "Downloading $assetName from GitHub ($assetSize bytes)..."
    $curl = Get-Command curl.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($curl) {
        $flags = @('--fail','--location','--silent','--show-error','--retry','3','--connect-timeout','30','--proto','=https','--proto-redir','=https')
        & $curl.Source @flags --continue-at - --output $Path -- $assetUrl
        if ($LASTEXITCODE -in 33,36) { & $curl.Source @flags --output $Path -- $assetUrl }
        if ($LASTEXITCODE -ne 0) { throw "Download failed (curl $LASTEXITCODE). Run the same command to retry." }
    } else {
        $priorTls = [Net.ServicePointManager]::SecurityProtocol
        $client = New-Object Net.WebClient
        try {
            [Net.ServicePointManager]::SecurityProtocol = $priorTls -bor [Net.SecurityProtocolType]::Tls12
            $client.DownloadFile($assetUrl, $Path)
        } finally {
            $client.Dispose()
            [Net.ServicePointManager]::SecurityProtocol = $priorTls
        }
    }
    if (-not (Test-Package $Path)) { throw 'Release ZIP length or SHA-256 mismatch. Installation stopped.' }
}

function Write-Launcher([string]$Name, [string]$Directory) {
    $dest = Join-Path $Directory $Name
    $body = @( '@echo off', 'setlocal DisableDelayedExpansion', 'for %%I in ("%~dp0.") do set "STUDIO_DEPLOY_DIR=%%~fI"', ('"%STUDIO_DEPLOY_DIR%.media\{0}\DeepSeek-Studio\{1}"' -f $tag,$Name), '' ) -join "`r`n"
    if ([IO.File]::Exists($dest)) {
        if ([IO.File]::ReadAllText($dest) -ceq $body) { return $dest }
        $dest = Join-Path $Directory ('Studio-' + $tag + '-' + $Name)
        if ([IO.File]::Exists($dest) -and [IO.File]::ReadAllText($dest) -cne $body) { throw "Existing launcher conflict: $dest" }
    }
    $temp = $dest + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    if (-not [IO.File]::Exists($dest)) {
        try {
            [IO.File]::WriteAllText($temp, $body, [Text.Encoding]::ASCII)
            [IO.File]::Move($temp, $dest)
        } finally { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
    }
    return $dest
}

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) { throw 'Windows x64 is required.' }
$arch = $env:PROCESSOR_ARCHITECTURE
if ($env:PROCESSOR_ARCHITEW6432) { $arch = $env:PROCESSOR_ARCHITEW6432 }
if ($arch -ne 'AMD64') { throw "This package requires Windows x64. Detected $arch." }
if (-not $InstallDirectory) {
    $local = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
    $InstallDirectory = Join-Path $local 'DSH-Studio\040r1-github1'
}
if ($InstallDirectory -notmatch '^[A-Za-z]:[\\/]') { throw 'Choose an absolute path on a local drive.' }
$root = [IO.Path]::GetFullPath($InstallDirectory).TrimEnd('\','/')
if ($root.Length -le 2) { throw 'Choose a dedicated application folder, not the drive root.' }
$cache = $root + '.media'
$versionDir = Join-Path $cache $tag
$kit = Join-Path $versionDir 'DeepSeek-Studio'
if ($PackagePath) {
    $PackagePath = (Get-Item -LiteralPath $PackagePath).FullName
    if (-not (Test-Package $PackagePath)) { throw 'Offline ZIP length or SHA-256 mismatch. Installation stopped.' }
}
[void][IO.Directory]::CreateDirectory($cache)
$lockPath = Join-Path $cache ($tag + '.lock')
try { $lock = [IO.File]::Open($lockPath, 'OpenOrCreate', 'ReadWrite', 'None') }
catch [IO.IOException] { throw "Cannot acquire the installation lock at $lockPath. If another installer is running, let it finish." }
try {
    if (-not (Test-Media $kit)) {
        $download = Join-Path $cache ($assetName + '.part')
        if (-not $PackagePath) { Receive-Package $download; $PackagePath = $download }
        $stage = Join-Path $cache ('stage-' + [guid]::NewGuid().ToString('N'))
        $saved = $null
        try {
            Write-Host 'Extracting and checking the offline installation media...'
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [IO.Compression.ZipFile]::ExtractToDirectory($PackagePath, $stage)
            if (-not (Test-Media (Join-Path $stage 'DeepSeek-Studio'))) { throw 'Extracted media failed verification.' }
            if ([IO.Directory]::Exists($versionDir)) {
                $saved = $versionDir + '.saved-' + [guid]::NewGuid().ToString('N')
                [IO.Directory]::Move($versionDir, $saved)
            }
            try { [IO.Directory]::Move($stage, $versionDir) }
            catch { if ($saved -and -not [IO.Directory]::Exists($versionDir)) { [IO.Directory]::Move($saved, $versionDir) }; throw }
        } finally { if ([IO.Directory]::Exists($stage)) { [IO.Directory]::Delete($stage, $true) } }
        if ($PackagePath -eq $download) { [IO.File]::Delete($download) }
    }
    $previous = @{}
    foreach ($key in @('STUDIO_DEPLOY_DIR','NODE_OPTIONS','NODE_PATH','ELECTRON_RUN_AS_NODE')) { $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process') }
    try {
        $env:STUDIO_DEPLOY_DIR = $root
        $env:NODE_OPTIONS = $null
        $env:NODE_PATH = $null
        $env:ELECTRON_RUN_AS_NODE = $null
        & (Join-Path $kit 'kit\node.exe') (Join-Path $kit 'kit\boot.cjs') --check
        if ($LASTEXITCODE -ne 0) { throw "Harness setup failed. See $root\setup.log" }
    } finally {
        foreach ($key in $previous.Keys) { [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process') }
    }
    $start = Write-Launcher 'Start.cmd' $root
    [void](Write-Launcher 'Check.cmd' $root)
    [void](Write-Launcher 'Settings.cmd' $root)
    Write-Host "Installed and checked. Open: $start"
} finally { $lock.Dispose() }
