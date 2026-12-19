# Windows PowerShell 5.1+. Only run real downloads in a disposable Windows VM.
#   .\test-cli-install-matrix.ps1 -Exe .\U-King.exe -DisposableMachine
#   .\test-cli-install-matrix.ps1 -Exe .\U-King.exe -DisposableMachine -Tools codex,hermes -Profiles Existing
#   pwsh -NoProfile -File ./scripts/test-cli-install-matrix.ps1 -SelfTest
# Exit 0 = all requested cases passed, 1 = failed, 2 = incomplete/blocked.
# Never authenticates or submits a model request. UKING_TEST_HOME is not an OS sandbox.
[CmdletBinding()]
param(
    [string]$Exe = 'C:\uking-test\U-King.exe',
    [ValidateSet('claude-code', 'codex', 'pi', 'hermes', 'antigravity-cli')]
    [string[]]$Tools = @('claude-code', 'codex', 'pi', 'hermes', 'antigravity-cli'),
    [ValidateSet('Both', 'Empty', 'Existing')][string]$Profiles = 'Both',
    [switch]$DisposableMachine,
    [switch]$SelfTest
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$utf8 = [Text.UTF8Encoding]::new($false)
$windowsHost = [Environment]::OSVersion.Platform -eq [PlatformID]::Win32NT
$fixtures = @{
    '.claude.json' = '{"projects":{}}'
    '.claude/settings.json' = '{"env":{"ANTHROPIC_AUTH_TOKEN":"demo"}}'
    '.claude/.credentials.json' = '{"claudeAiOauth":{"accessToken":"demo"}}'
    '.codex/config.toml' = 'model = "demo"'
    '.codex/auth.json' = '{"tokens":{"access_token":"demo"}}'
    '.pi/agent/auth.json' = '{"demo":{"type":"api_key","key":"demo"}}'
    '.pi/agent/settings.json' = '{"defaultProvider":"demo"}'
    '.pi/agent/models.json' = '{"providers":{}}'
    '.uking/active-drivers.json' = '{"pi":"official","claude":"official"}'
}

# U-King sandbox, real Windows CLI default (redirected LOCALAPPDATA), sandbox legacy migration source.
foreach ($dir in @('.hermes', 'AppData/Local/hermes', 'LocalAppData/hermes')) {
    $fixtures["$dir/.env"] = "DEMO=true`n"
    $fixtures["$dir/config.yaml"] = "model:`n  default: demo`n"
    $fixtures["$dir/auth.json"] = '{"credential_pool":{}}'
}

function Initialize-TestProfile($Root, $Existing) {
    foreach ($name in @('AppData/Local', 'AppData/Roaming', 'tmp', '示例 项目')) {
        [void][IO.Directory]::CreateDirectory((Join-Path $Root $name))
    }
    if ($Existing) {
        foreach ($name in $fixtures.Keys) {
            $target = Join-Path $Root $name
            [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
            [IO.File]::WriteAllText($target, $fixtures[$name], $utf8)
        }
    }
}

function Assert-TestProfile($Root, $Existing) {
    foreach ($name in $fixtures.Keys) {
        $target = Join-Path $Root $name
        if (-not $Existing) {
            if (Test-Path -LiteralPath $target) { throw "unexpected config $name" }
        } elseif (-not [IO.File]::Exists($target) -or
            [Convert]::ToBase64String([IO.File]::ReadAllBytes($target)) -cne
            [Convert]::ToBase64String($utf8.GetBytes($fixtures[$name]))) {
            throw "config changed $name"
        }
    }
}

function Get-TestEnvironment($Root) {
    $vars = @{
        USERPROFILE = $Root; HOME = $Root; UKING_TEST_HOME = $Root
        APPDATA = (Join-Path $Root 'AppData/Roaming'); LOCALAPPDATA = (Join-Path $Root 'AppData/Local')
        TEMP = (Join-Path $Root 'tmp'); TMP = (Join-Path $Root 'tmp')
        npm_config_cache = (Join-Path $Root 'npm-cache'); PIP_CACHE_DIR = (Join-Path $Root 'pip-cache')
        DISABLE_TELEMETRY = '1'; DISABLE_AUTOUPDATER = '1'; CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
        POWERSHELL_TELEMETRY_OPTOUT = '1'; DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    }
    foreach ($key in @('SystemRoot', 'windir', 'SystemDrive', 'ProgramFiles', 'ProgramFiles(x86)',
                       'ComSpec', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'PATHEXT')) {
        $value = [Environment]::GetEnvironmentVariable($key)
        if ($value) { $vars[$key] = $value }
    }
    if ($windowsHost) {
        $vars.HOMEDRIVE = [IO.Path]::GetPathRoot($Root).TrimEnd('\')
        $vars.HOMEPATH = $Root.Substring($vars.HOMEDRIVE.Length)
        $sys = [Environment]::SystemDirectory
        $vars.PATH = "$sys;$env:SystemRoot;$sys\Wbem;$sys\WindowsPowerShell\v1.0"
    }
    return $vars
}

function Invoke-TestProcess($File, $Arguments, $Directory, $Variables, $Seconds) {
    $info = [Diagnostics.ProcessStartInfo]::new()
    $info.FileName = $File
    $info.Arguments = $Arguments
    $info.WorkingDirectory = $Directory
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $utf8
    $info.StandardErrorEncoding = $utf8
    $info.EnvironmentVariables.Clear()
    foreach ($key in $Variables.Keys) { $info.EnvironmentVariables[$key] = $Variables[$key] }
    $child = [Diagnostics.Process]::Start($info)
    try {
        $child.StandardInput.Close()
        $stdout = $child.StandardOutput.ReadToEndAsync()
        $stderr = $child.StandardError.ReadToEndAsync()
        if (-not $child.WaitForExit(1000 * $Seconds)) { throw 'timeout' }
        if (-not $stdout.Wait(5000) -or -not $stderr.Wait(5000)) { throw 'output timeout' }
        if ($child.ExitCode -ne 0) { throw "exit $($child.ExitCode)" }
        return $stdout.Result
    } finally {
        if (-not $child.HasExited) {
            if ($windowsHost) {
                $killer = Start-Process -FilePath (Join-Path ([Environment]::SystemDirectory) 'taskkill.exe') -ArgumentList @('/T','/F','/PID',$child.Id) -WindowStyle Hidden -PassThru
                if (-not $killer.WaitForExit(5000)) { $killer.Kill() }
                $killer.Dispose()
            }
            if (-not $child.HasExited) { $child.Kill() }
        }
        $child.Dispose()
    }
}

function Assert-InstallReport($Raw, $Tool) {
    # --selfcheck writes provider fixtures. --install-gate-test does only the requested install,
    # but returns exit 0 and ok=true for healthy-fail as well, so check the case itself.
    $report = $Raw | ConvertFrom-Json
    if ($report.ok -isnot [bool] -or -not $report.ok -or $report.bad -ne 0 -or
        @($report.cases).Count -ne 1 -or $report.cases[0].tool -cne $Tool -or
        $report.cases[0].install_ok -isnot [bool] -or -not $report.cases[0].install_ok -or
        $report.cases[0].verdict -notin @('healthy-pass','repaired-pass')) {
        throw 'installer did not verify requested CLI'
    }
}

function Find-TestCli($Root, $Tool) {
    $bin = if ($Tool -eq 'claude-code') { 'claude' } else { $Tool }
    foreach ($dir in @('.uking/runtime/node','AppData/Roaming/npm','.uking/runtime/python/Scripts','bin','.local/bin')) {
        foreach ($ext in @('exe','cmd')) {
            $file = Join-Path $Root "$dir/$bin.$ext"
            if (-not [IO.File]::Exists($file)) { continue }
            for ($item = $file; $item -ne $Root; $item = [IO.Path]::GetDirectoryName($item)) {
                if ([IO.File]::GetAttributes($item) -band [IO.FileAttributes]::ReparsePoint) {
                    throw 'CLI path uses a link'
                }
            }
            return $file
        }
    }
    throw 'missing a CLI installed in this case'
}

function Get-CliVersion($Text) {
    if ($Text -notmatch '(?im)^\s*(?:(?:claude code|codex-cli|pi|hermes(?: agent)?)\s+)?v?(\d+\.\d+\.\d+)(?=$|[-+\s])') {
        throw 'missing CLI version'
    }
    return $Matches[1]
}

function Invoke-InstallCase($Tool, $Existing) {
    $result = [ordered]@{ tool=$Tool; existingConfig=$Existing; status='failed'; stage='prepare' }
    if ($Tool -eq 'antigravity-cli') {
        # The manifest refuses to run the third-party Windows installer under UKING_TEST_HOME.
        $result.status = 'blocked'
        $result.stage = 'requires separate disposable Windows system test'
        return $result
    }
    $root = Join-Path ([IO.Path]::GetTempPath()) ('验证-' + [Guid]::NewGuid().ToString('N').Substring(0, 16))
    try {
        Initialize-TestProfile $root $Existing
        $binary = Join-Path $root 'U-King.exe'
        [IO.File]::Copy($Exe, $binary)
        $vars = Get-TestEnvironment $root
        $project = Join-Path $root '示例 项目'
        $beforePath = [Environment]::GetEnvironmentVariable('Path', 'User')
        $beforePolicy = Get-ExecutionPolicy -Scope CurrentUser
        try {
            $result.stage = 'install'
            $raw = Invoke-TestProcess $binary "--install-gate-test $Tool" $project $vars 900
            $result.stage = 'report'
            Assert-InstallReport $raw $Tool
            $result.stage = 'profile'
            Assert-TestProfile $root $Existing
            $result.stage = 'version'
            $cli = Find-TestCli $root $Tool
            $vars.PATH = (Join-Path $root '.uking/runtime/node') + ';' + $vars.PATH
            if ($cli.EndsWith('.cmd')) {
                $raw = Invoke-TestProcess (Join-Path ([Environment]::SystemDirectory) 'cmd.exe') "/d /v:off /c .\$([IO.Path]::GetFileName($cli)) --version" ([IO.Path]::GetDirectoryName($cli)) $vars 45
            } else {
                $raw = Invoke-TestProcess $cli '--version' $project $vars 45
            }
            $result.version = Get-CliVersion $raw
        } finally {
            if ($beforePath -cne [Environment]::GetEnvironmentVariable('Path', 'User') -or
                $beforePolicy -ne (Get-ExecutionPolicy -Scope CurrentUser)) {
                $result.stage = 'user environment changed'
                throw 'user environment changed'
            }
            try { Assert-TestProfile $root $Existing } catch {
                $result.stage = 'profile'
                # Only emit whitelisted relative fixture names, never the contents.
                $name = $_.Exception.Message.Split(' ')[-1]
                if ($fixtures.ContainsKey($name)) { $result.config = $name }
                throw
            }
        }
        $result.status = 'passed'
        $result.stage = 'complete'
    } catch {
        # Do not print raw installer errors, command output, paths or credentials.
        if ($_.Exception.Message -eq 'timeout') { $result.stage += ' timeout' }
    } finally {
        if ([IO.Directory]::Exists($root)) {
            try { [IO.Directory]::Delete($root, $true) } catch {
                $result.status = 'failed'
                $result.stage = 'cleanup'
            }
        }
    }
    return $result
}

function Assert-Rejected([scriptblock]$Check) {
    try { & $Check | Out-Null } catch { return }
    throw "expected rejection: $Check"
}

if ($SelfTest) {
    $root = Join-Path ([IO.Path]::GetTempPath()) ('验证-' + [Guid]::NewGuid().ToString('N').Substring(0, 16))
    try {
        Initialize-TestProfile $root $false
        Assert-TestProfile $root $false
        Assert-Rejected { Find-TestCli $root 'pi' }
        Initialize-TestProfile $root $true
        Assert-TestProfile $root $true
        Assert-Rejected { Assert-TestProfile $root $false }
        [IO.File]::AppendAllText((Join-Path $root '.codex/auth.json'), ' ', $utf8)
        Assert-Rejected { Assert-TestProfile $root $true }
        $shim = Join-Path $root '.uking/runtime/node/claude.cmd'
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($shim))
        [IO.File]::WriteAllText($shim, 'demo', $utf8)
        if ((Find-TestCli $root 'claude-code') -ne $shim) { throw 'wrong CLI path' }
        $ok = '{"ok":true,"bad":0,"cases":[{"tool":"pi","install_ok":true,"verdict":"healthy-pass"}]}'
        Assert-InstallReport $ok 'pi'
        Assert-Rejected { Assert-InstallReport $ok 'codex' }
        Assert-Rejected { Assert-InstallReport ($ok.Replace('ok":true,"verdict":"healthy-pass','ok":false,"verdict":"healthy-fail')) 'pi' }
        Assert-Rejected { Assert-InstallReport ($ok.Replace('install_ok":true','install_ok":"false"')) 'pi' }
        foreach ($line in @('2.1.353 (Claude Code)', 'codex-cli 0.179.0', '1.10.0', 'Hermes Agent v0.19.0 (demo)')) {
            if (-not (Get-CliVersion $line)) { throw 'valid version rejected' }
        }
        Assert-Rejected { Get-CliVersion 'Error installing demo 1.0.0' }
        $runner = if ($PSVersionTable.PSEdition -eq 'Desktop') { 'powershell.exe' }
            elseif ($windowsHost) { 'pwsh.exe' } else { 'pwsh' }
        $runner = Join-Path $PSHOME $runner
        $vars = Get-TestEnvironment $root
        if ($vars.ContainsKey('OPENAI_API_KEY') -or $vars.ContainsKey('ANTHROPIC_API_KEY') -or
            $vars.USERPROFILE -cne $root -or $vars.HOME -cne $root) { throw 'unsafe child environment' }
        $dir = Join-Path $root '示例 项目'
        $probe = '-NoProfile -NonInteractive -Command "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false); [Console]::Write($env:UKING_TEST_HOME)"'
        if ((Invoke-TestProcess $runner $probe $dir $vars 15) -cne $root) { throw 'sandbox mismatch' }
        Assert-Rejected { Invoke-TestProcess $runner '-NoProfile -NonInteractive -Command "exit 9"' $dir $vars 15 }
        Assert-Rejected { Invoke-TestProcess $runner '-NoProfile -NonInteractive -Command "Start-Sleep 30"' $dir $vars 1 }
        if ((Invoke-InstallCase 'antigravity-cli' $false).status -ne 'blocked') { throw 'unsafe agy' }
        Write-Output '{"ok":true,"offline":true}'
    } finally {
        if ([IO.Directory]::Exists($root)) { [IO.Directory]::Delete($root, $true) }
    }
    exit 0
}

if (-not $DisposableMachine -or -not $windowsHost -or -not (Test-Path -LiteralPath $Exe -PathType Leaf)) {
    Write-Output '{"ok":false,"error":"Requires -DisposableMachine, Windows and -Exe pointing to a test binary"}'
    exit 2
}
$Exe = (Get-Item -LiteralPath $Exe).FullName
$sha256 = (Get-FileHash -LiteralPath $Exe -Algorithm SHA256).Hash
$cases = @(foreach ($tool in $Tools) {
    if ($Profiles -ne 'Existing') { Invoke-InstallCase $tool.ToLowerInvariant() $false }
    if ($Profiles -ne 'Empty') { Invoke-InstallCase $tool.ToLowerInvariant() $true }
})
$failed = @($cases | Where-Object { $_.status -eq 'failed' }).Count
$blocked = @($cases | Where-Object { $_.status -eq 'blocked' }).Count
$passed = $cases.Count - $failed - $blocked
[ordered]@{
    ok=($passed -gt 0 -and $passed -eq $cases.Count)
    binarySha256=$sha256; protectedFiles=$fixtures.Count
    passed=$passed; failed=$failed; blocked=$blocked; cases=$cases
} | ConvertTo-Json -Depth 5 -Compress
if ($failed) { exit 1 }
if ($blocked -or -not $passed) { exit 2 }
