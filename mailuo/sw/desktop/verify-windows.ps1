# Run on a disposable Windows account, from sw after npm ci.
param([Parameter(Mandatory=$true)][string] $Installer)
$ErrorActionPreference = 'Stop'
$msi = (Resolve-Path -LiteralPath $Installer).Path
$client = Join-Path $env:LOCALAPPDATA 'Programs\Mailuo'
$exe = Join-Path $client 'Mailuo.exe'
$test = Join-Path $env:TEMP ('Mailuo-' + [guid]::NewGuid())
$shortcuts = @('DesktopDirectory','Programs') | ForEach-Object {
    Join-Path ([Environment]::GetFolderPath($_)) 'Mailuo.lnk'
}
foreach ($path in @($client)+$shortcuts) {
    if (Test-Path -LiteralPath $path) { throw "Existing installation or shortcut at $path" }
}
New-Item -ItemType Directory -Path $test | Out-Null
function Invoke-MailuoInstaller([string] $mode, [string] $step) {
    $log = Join-Path $test "$step.log"
    $params = "$mode ""$msi"" /qn /norestart /lv ""$log"""
    Write-Host "Running $step"
    $job = Start-Process msiexec.exe -ArgumentList $params -PassThru
    if (!$job.WaitForExit(90000)) {
        Get-Content -LiteralPath $log -Tail 25
        throw "Installer $step timed out"
    }
    if ($job.ExitCode -ne 0) {
        Get-Content -LiteralPath $log -Tail 25
        throw "Installer $step failed with code $($job.ExitCode)"
    }
    Write-Host "OK $step"
}
function Test-MailuoEditor([string] $phase) {
    node "$PSScriptRoot/accept.mjs" $exe $test $phase
    if ($LASTEXITCODE -ne 0) { throw "Editor $phase failed" }
}
function Get-MailuoState {
    Get-ChildItem -LiteralPath $test -Recurse -File -Filter 'session.json' |
        Sort-Object FullName | ForEach-Object {
            Get-ChildItem -LiteralPath $_.DirectoryName -File -Recurse |
                Sort-Object FullName | Get-FileHash | Select-Object Path,Hash
        } | ConvertTo-Json -Compress
}
Write-Host "Evidence at $test"
Invoke-MailuoInstaller /i install
try {
    $notice = Join-Path $client 'LICENSE.txt'
    if ((Get-FileHash $notice).Hash -ne (Get-FileHash "$PSScriptRoot/../../LICENSE").Hash) {
        throw 'Installed MITNC license mismatch'
    }
    foreach ($file in 'LICENSE.electron.txt','LICENSES.chromium.html','THIRD-PARTY.txt') {
        if (!(Test-Path (Join-Path $client $file))) { throw "Missing $file" }
    }
    Write-Host 'OK MITNC and dependency notices'
    $shell = New-Object -ComObject WScript.Shell
    foreach ($path in $shortcuts) {
        if ($shell.CreateShortcut($path).TargetPath -ne $exe) { throw "Wrong shortcut at $path" }
    }
    Test-MailuoEditor create
    $saved = Get-MailuoState
    if (!$saved) { throw 'Missing saved data' }
    $resource = Join-Path $client 'resources\app\icon.png'
    Remove-Item -LiteralPath $resource
    Invoke-MailuoInstaller /fa repair
    if (!(Test-Path $resource)) { throw 'Repair failed' }
    Invoke-MailuoInstaller /x uninstall
    foreach ($path in @($exe)+$shortcuts) {
        if (Test-Path $path) { throw "Still installed at $path" }
    }
    if ((Get-MailuoState) -ne $saved) { throw 'Project data changed during repair or removal' }
    Invoke-MailuoInstaller /i reinstall
    if ((Get-MailuoState) -ne $saved) { throw 'Project data changed during reinstall' }
    Test-MailuoEditor reopen
} finally {
    if (Test-Path -LiteralPath $exe) { Invoke-MailuoInstaller /x cleanup }
}
