param([string]$Proxy, [string]$Toolchain='1.99.1')
$ErrorActionPreference='Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$toolsDirectory=Join-Path $projectRoot '.crossnode\toolchains'
New-Item -ItemType Directory -Force -Path $toolsDirectory | Out-Null
$env:RUSTUP_HOME=Join-Path $toolsDirectory 'rustup'
$env:CARGO_HOME=Join-Path $toolsDirectory 'cargo'
$installer=Join-Path $toolsDirectory 'rustup-init.exe'
$download='https://static.rust-lang.org/rustup/dist/x86_64-pc-windows-msvc/rustup-init.exe'
$curlArgs=@('--fail','--location','--silent','--show-error','--connect-timeout','15','--max-time','120')
if($Proxy){$curlArgs+=@('--proxy',$Proxy);$env:HTTPS_PROXY=$Proxy;$env:HTTP_PROXY=$Proxy}
& curl.exe @curlArgs $download --output $installer
if($LASTEXITCODE -ne 0){throw 'Official Rustup download failed'}
$checksum=& curl.exe @curlArgs ($download+'.sha256')
if($LASTEXITCODE -ne 0 -or (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant() -ne ($checksum -split '\s+')[0]){throw 'Rustup SHA256 check failed'}
& $installer -y --no-modify-path --profile minimal --default-toolchain $Toolchain
if($LASTEXITCODE -ne 0){throw 'Rust toolchain installation failed'}
Write-Output 'Project-scoped Rust is ready. Global PATH was not changed.'
