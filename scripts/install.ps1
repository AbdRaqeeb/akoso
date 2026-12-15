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
$Arch = if ($env:PROCESSOR_ARCHITECTURE -match "ARM") { "arm64" } else { "x64" }
$BinDir = Join-Path $env:LOCALAPPDATA "Programs\akoso"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$Exe = Join-Path $BinDir "akoso.exe"
$Url = "https://github.com/$Repo/releases/latest/download/akoso-windows-$Arch.exe"
Write-Host ("{0,-11} {1}" -f "downloading:", $Url)
Invoke-WebRequest -Uri $Url -OutFile $Exe -UseBasicParsing

$args = @("install")
if ($Service) { $args += "--service", "--listen", $Listen }
& $Exe @args
