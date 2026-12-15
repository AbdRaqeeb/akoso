# Install Alákòóso on Windows: download the release executable and set up services.
#
#   irm https://raw.githubusercontent.com/AbdRaqeeb/alakoso/main/scripts/install.ps1 | iex
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/AbdRaqeeb/alakoso/main/scripts/install.ps1))) -Service
#
# Options:
#   -Service       Also create the Task Scheduler entries for `alakoso ui` and
#                  `alakoso supervise` (start at logon, restart if they stop).
#   -Listen ADDR   Dashboard bind address (default 127.0.0.1).

param(
    [switch]$Service,
    [string]$Listen = "127.0.0.1"
)

$ErrorActionPreference = "Stop"
$Repo = if ($env:ALAKOSO_REPO) { $env:ALAKOSO_REPO } else { "AbdRaqeeb/alakoso" }
$Arch = if ($env:PROCESSOR_ARCHITECTURE -match "ARM") { "arm64" } else { "x64" }
$BinDir = Join-Path $env:LOCALAPPDATA "Programs\alakoso"
New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
$Exe = Join-Path $BinDir "alakoso.exe"
$Url = "https://github.com/$Repo/releases/latest/download/alakoso-windows-$Arch.exe"
Write-Host ("{0,-11} {1}" -f "downloading:", $Url)
Invoke-WebRequest -Uri $Url -OutFile $Exe -UseBasicParsing

$args = @("install")
if ($Service) { $args += "--service", "--listen", $Listen }
& $Exe @args
