# Install Akoso on Windows: download the release executable and set up services.
#
#   irm https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/AbdRaqeeb/akoso/main/scripts/install.ps1))) -Service
#
# Options:
#   -Service       Also create the Task Scheduler entries for `akoso ui` and
#                  `akoso supervise` (start at logon, restart if they stop).
#   -Listen ADDR   Dashboard bind address (default 127.0.0.1).

param(
    [switch]$Service,
    [string]$Listen = "127.0.0.1"
)

$ErrorActionPreference = "Stop"
$Repo = if ($env:AKOSO_REPO) { $env:AKOSO_REPO } else { "AbdRaqeeb/akoso" }
# Releases ship an x64 build only; Windows on ARM runs it through emulation.
$Arch = "x64"
$BinDir = Join-Path $env:LOCALAPPDATA "Programs\akoso"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$Exe = Join-Path $BinDir "akoso.exe"
$Ref = if ($env:AKOSO_REF) { $env:AKOSO_REF } else { "latest" }
$Base = if ($Ref -eq "latest") { "https://github.com/$Repo/releases/latest/download" } else { "https://github.com/$Repo/releases/download/$Ref" }
$Asset = "akoso-windows-$Arch.exe"
$Url = "$Base/$Asset"
$Tmp = Join-Path ([System.IO.Path]::GetTempPath()) ("akoso-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force -Path $Tmp | Out-Null
try {
    Write-Host ("{0,-11} {1}" -f "downloading:", $Url)
    try {
        Invoke-WebRequest -Uri $Url -OutFile (Join-Path $Tmp $Asset) -UseBasicParsing
    } catch {
        throw "could not download $Url (is there a release yet? see https://github.com/$Repo/releases)"
    }
    # Check the download against the release's SHA256SUMS.txt.
    Invoke-WebRequest -Uri "$Base/SHA256SUMS.txt" -OutFile (Join-Path $Tmp "SHA256SUMS.txt") -UseBasicParsing
    $Want = (Get-Content (Join-Path $Tmp "SHA256SUMS.txt") | Where-Object { $_ -match "\s\*?$([regex]::Escape($Asset))$" } | ForEach-Object { ($_ -split "\s+")[0] }) | Select-Object -First 1
    $Got = (Get-FileHash -Algorithm SHA256 (Join-Path $Tmp $Asset)).Hash.ToLower()
    if (-not $Want -or $Want.ToLower() -ne $Got) { throw "checksum mismatch for $Asset (expected $Want, got $Got)" }
    Write-Host "checksum ok"
    Move-Item -Force (Join-Path $Tmp $Asset) $Exe
} finally {
    Remove-Item -Recurse -Force $Tmp -ErrorAction SilentlyContinue
}

$args = @("install")
if ($Service) { $args += "--service", "--listen", $Listen }
& $Exe @args
