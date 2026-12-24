param(
    [Parameter(Position = 0)]
    [string]$Tarball
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Fail([string]$Message) {
    throw "vera install: $Message"
}

function Get-Setting([string]$Name, [string]$Default) {
    $value = [Environment]::GetEnvironmentVariable($Name)
    if ([string]::IsNullOrEmpty($value)) { return $Default }
    return $value
}

function Download([string]$Url, [string]$Destination) {
    try {
        Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $Destination
    } catch {
        Fail "download failed: $Url"
    }
}

# The public keys that may sign a release. scripts/release-keys.ts writes them.
$releaseKeys = @'
'@

# Windows PowerShell cannot load a PEM key. In an RSA 4096 public key the 512-byte modulus always starts at byte 33.
function Get-ReleaseKeys {
    foreach ($match in [regex]::Matches($releaseKeys, '-----BEGIN PUBLIC KEY-----([^-]+)-----END PUBLIC KEY-----')) {
        $der = [Convert]::FromBase64String(($match.Groups[1].Value -replace '\s', ''))
        if ($der.Length -ne 550) { Fail 'this installer holds a release key it cannot read' }
        $parameters = New-Object Security.Cryptography.RSAParameters
        $parameters.Modulus = [byte[]]$der[33..544]
        $parameters.Exponent = [byte[]]$der[547..549]
        $rsa = New-Object Security.Cryptography.RSACryptoServiceProvider
        $rsa.ImportParameters($parameters)
        $rsa
    }
}

# Downloads the checksum list of the release at $Base, stops unless a release key signed it for $Version,
# and returns the signed sum of $Asset.
function Get-SignedSum([string]$Base, [string]$Version, [string]$Asset, [string]$Directory) {
    $keys = @(Get-ReleaseKeys)
    if ($keys.Count -eq 0) { Fail 'this installer has no release signing key, so it cannot check a download' }
    $list = Join-Path $Directory 'SHA256SUMS'
    Download "$Base/SHA256SUMS" $list
    Download "$Base/SHA256SUMS.sig" "$list.sig"
    $content = [IO.File]::ReadAllBytes($list)
    $signature = [IO.File]::ReadAllBytes("$list.sig")
    $signed = @($keys | Where-Object { $_.VerifyData($content, 'SHA256', $signature) }).Count -gt 0
    if (-not $signed) { Fail "the signature on Vera $Version does not match a Vera release key, so it was not installed" }
    $lines = [Text.Encoding]::ASCII.GetString($content) -split "`n"
    if ($lines[0] -cne "# Vera release $Version") { Fail "the signed checksum list is not for Vera $Version, so it was not installed" }
    foreach ($line in $lines) {
        if ($line -cmatch '^([0-9a-f]{64})  (.+)$' -and $Matches[2] -ceq $Asset) { return $Matches[1] }
    }
    Fail "Vera $Version has no signed $Asset"
}

function Test-PathEntry([string]$PathValue, [string]$Directory) {
    foreach ($entry in ($PathValue -split ';')) {
        $candidate = [Environment]::ExpandEnvironmentVariables($entry.Trim().Trim('"')).TrimEnd('\', '/')
        if ([string]::Equals($candidate, $Directory.TrimEnd('\', '/'), [StringComparison]::OrdinalIgnoreCase)) {
            return $true
        }
    }
    return $false
}

function Set-UserPath([string]$Bin) {
    $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    if ($null -eq $key) { Write-Warning "Could not update the user PATH. Add $Bin to PATH manually."; return }
    try {
        $userPath = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    } finally { $key.Close() }
    if (Test-PathEntry $userPath $Bin) { return }
    if ($env:VERA_NO_MODIFY_PATH -eq '1') {
        Write-Host "Add $Bin to your user PATH manually."
        return
    }
    try {
        $updated = if ([string]::IsNullOrEmpty($userPath)) { $Bin } else { $userPath.TrimEnd(';') + ';' + $Bin }
        $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
        try { $key.SetValue('Path', $updated, [Microsoft.Win32.RegistryValueKind]::ExpandString) }
        finally { $key.Close() }
        if (-not ('VeraEnvironmentNotification' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class VeraEnvironmentNotification {
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
}
'@
        }
        $result = [UIntPtr]::Zero
        [VeraEnvironmentNotification]::SendMessageTimeout([IntPtr]0xffff, 0x1a, [UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result) | Out-Null
        Write-Host "Added $Bin to the user PATH. Open a new terminal window."
    } catch {
        Write-Warning "Could not update the user PATH. Add $Bin to PATH manually."
    }
}

function Get-LinkTarget([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
    if ($null -eq $item) { return $null }
    if ($item.LinkType -ne 'Junction') { Fail "$Path is not a release junction; it was left alone" }
    return [string]$item.Target
}

function Invoke-FileRetry([scriptblock]$Operation) {
    for ($attempt = 0; ; $attempt++) {
        try { & $Operation; return }
        catch [System.IO.IOException], [System.UnauthorizedAccessException] {
            if ($attempt -ge 4) { throw }
            Start-Sleep -Milliseconds 100
        }
    }
}

function Remove-ReleaseLink([string]$Path) {
    if ($null -ne (Get-LinkTarget $Path)) {
        Invoke-FileRetry { [IO.Directory]::Delete($Path) }
    }
}

function Set-ReleaseLink([string]$Path, [string]$Target) {
    $parent = Split-Path -Parent $Path
    $name = Split-Path -Leaf $Path
    $temporary = Join-Path $parent ".$name.$PID"
    $backup = Join-Path $parent ".$name.previous"
    Remove-ReleaseLink $temporary
    New-Item -ItemType Junction -Path $temporary -Target $Target | Out-Null
    $moved = $false
    try {
        if ($null -ne (Get-LinkTarget $Path)) {
            Remove-ReleaseLink $backup
            Invoke-FileRetry { [IO.Directory]::Move($Path, $backup) }
            $moved = $true
        }
        Invoke-FileRetry { [IO.Directory]::Move($temporary, $Path) }
    } catch {
        if ($moved) {
            try { Invoke-FileRetry { [IO.Directory]::Move($backup, $Path) } }
            catch { Write-Warning "Could not restore $Path from $backup." }
        }
        throw
    } finally {
        Remove-ReleaseLink $temporary
    }
}

$work = Join-Path ([IO.Path]::GetTempPath()) ('vera-install-' + [Guid]::NewGuid().ToString('N'))
try {
    if ($args.Count -gt 0) { Fail 'usage: install.ps1 [vera-win32-<arch>.tar.gz]' }
    $desktop = Get-Setting 'VERA_DESKTOP' 'ask'
    if ($desktop -cnotin @('ask', 'yes', 'no')) { Fail "VERA_DESKTOP must be ask, yes or no, not '$desktop'" }
    $repo = Get-Setting 'VERA_REPO' 'nashaad/vera'
    New-Item -ItemType Directory -Path $work | Out-Null

    if ($Tarball) {
        if (-not (Test-Path -LiteralPath $Tarball -PathType Leaf)) { Fail "tarball not found: $Tarball" }
        $archive = (Resolve-Path -LiteralPath $Tarball).Path
        $checksum = "$archive.sha256"
        if (-not (Test-Path -LiteralPath $checksum -PathType Leaf)) { Fail "checksum not found: $checksum" }
        $expected = ((Get-Content -LiteralPath $checksum -Raw).Trim() -split '\s+')[0]
    } else {
        $architecture = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITEW6432')
        if (-not $architecture) { $architecture = $env:PROCESSOR_ARCHITECTURE }
        switch ($architecture) {
            'AMD64' { $arch = 'x64' }
            'ARM64' { $arch = 'arm64' }
            default { Fail "unsupported architecture: $architecture" }
        }
        $asset = "vera-win32-$arch.tar.gz"
        $version = Get-Setting 'VERA_VERSION' ''
        if (-not $version) {
            $api = Get-Setting 'VERA_RELEASES_API' "https://api.github.com/repos/$repo/releases?per_page=1"
            try {
                $response = Invoke-WebRequest -UseBasicParsing -Uri $api
                $release = @($response.Content | ConvertFrom-Json)[0]
                $tag = [string]$release.tag_name
                if ($tag -cnotmatch '^[A-Za-z0-9._+\-]+$') { throw 'invalid tag' }
                $version = $tag -creplace '^v', ''
                if (-not $version) { throw 'empty version' }
            } catch {
                Fail 'could not resolve the latest release; set VERA_VERSION to install a specific version'
            }
        }
        $base = (Get-Setting 'VERA_RELEASES_DOWNLOAD_BASE' "https://github.com/$repo/releases/download").TrimEnd('/') + "/v$version"
        $archive = Join-Path $work $asset
        $expected = Get-SignedSum $base $version $asset $work
        Write-Host "Downloading $asset"
        Download "$base/$asset" $archive
    }

    if ($expected -notmatch '^[a-fA-F0-9]{64}$' -or (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ine $expected) {
        Fail "checksum mismatch for $archive"
    }

    $entries = @(& tar.exe -tzf $archive)
    if ($LASTEXITCODE -ne 0) { Fail "could not inspect $archive" }
    foreach ($entry in $entries) {
        if ($entry -match '(^[\\/]|^[A-Za-z]:|(^|[\\/])\.\.([\\/]|$))') { Fail 'tarball holds a path outside its directory' }
    }
    $extract = Join-Path $work 'x'
    New-Item -ItemType Directory -Path $extract | Out-Null
    & tar.exe -xzf $archive -C $extract
    if ($LASTEXITCODE -ne 0) { Fail "could not unpack $archive" }
    $roots = @(Get-ChildItem -LiteralPath $extract -Force)
    if ($roots.Count -ne 1 -or -not $roots[0].PSIsContainer -or $roots[0].Name -cnotmatch '^vera-[A-Za-z0-9.+_-]+$') {
        Fail 'tarball does not hold one vera-<build> directory'
    }
    $build = $roots[0].Name
    $root = $roots[0].FullName
    $manifestPath = Join-Path $root 'manifest.json'
    if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) { Fail 'tarball has no release manifest' }
    $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
    if ($manifest.build_id -cne $build -or $manifest.platform -cne 'win32') { Fail 'tarball has an invalid Windows release manifest' }
    foreach ($required in @('bun.exe', 'clients\cli\main.ts')) {
        if (-not (Test-Path -LiteralPath (Join-Path $root $required) -PathType Leaf)) { Fail "tarball has no $required" }
    }

    $prefix = [IO.Path]::GetFullPath((Get-Setting 'VERA_INSTALL_PREFIX' (Join-Path $env:USERPROFILE '.local')))
    $share = Join-Path $prefix 'share\vera'
    $releases = Join-Path $share 'releases'
    $bin = Join-Path $prefix 'bin'
    $destination = Join-Path $releases $build
    New-Item -ItemType Directory -Force -Path $releases, $bin | Out-Null
    if (Test-Path -LiteralPath $destination) {
        Write-Host "Release $build is already installed"
    } else {
        $staged = Join-Path $releases ('.install-' + [Guid]::NewGuid().ToString('N'))
        try {
            Copy-Item -LiteralPath $root -Destination $staged -Recurse
            Move-Item -LiteralPath $staged -Destination $destination
        } finally {
            if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Recurse -Force -ErrorAction SilentlyContinue }
        }
    }
    $current = Join-Path $share 'current'
    $previous = Get-LinkTarget $current
    $knownGood = Join-Path $share 'known-good'
    # Installs made before the known-good link had a `rollback` link with the same meaning. Move it across once.
    $legacy = Join-Path $share 'rollback'
    $legacyTarget = Get-LinkTarget $legacy
    if ($legacyTarget) {
        if (-not (Get-LinkTarget $knownGood)) { Set-ReleaseLink $knownGood $legacyTarget }
        Remove-ReleaseLink $legacy
    }
    $knownGoodTarget = Get-LinkTarget $knownGood
    # Installing the known-good build again leaves the link alone, so it never names the build the user moved away from.
    $isKnownGood = $knownGoodTarget -and [string]::Equals($knownGoodTarget.TrimEnd('\'), $destination.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)
    if ($previous -and -not $isKnownGood -and -not [string]::Equals($previous.TrimEnd('\'), $destination.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) {
        Set-ReleaseLink $knownGood $previous
    }
    Set-ReleaseLink $current $destination
    # factory is the first build this install ran. Nothing replaces it, so it stays a last-resort build.
    $factory = Join-Path $share 'factory'
    if (-not (Test-Path -LiteralPath $factory)) { Set-ReleaseLink $factory $destination }

    $launcher = Join-Path $bin 'vera.cmd'
    $script = '@echo off' + "`r`n" + 'setlocal DisableDelayedExpansion' + "`r`n" + 'set "share=%~dp0..\share\vera"' + "`r`n" + 'set "release=%share%\current"' + "`r`n" + 'if not exist "%release%\bun.exe" set "release=%share%\.current.previous"' + "`r`n" + 'if not exist "%release%\bun.exe" if exist "%share%\known-good\bun.exe" (' + "`r`n" + '  echo vera: the current build cannot start. Running the known-good build instead. 1>&2' + "`r`n" + '  set "release=%share%\known-good"' + "`r`n" + ')' + "`r`n" + 'if not exist "%release%\bun.exe" if exist "%share%\factory\bun.exe" (' + "`r`n" + '  echo vera: the current and known-good builds cannot start. Running the factory build instead. 1>&2' + "`r`n" + '  set "release=%share%\factory"' + "`r`n" + ')' + "`r`n" + 'if not exist "%release%\bun.exe" (' + "`r`n" + '  echo vera: no working build is installed. Reinstall Vera with install.ps1. 1>&2' + "`r`n" + '  exit /b 1' + "`r`n" + ')' + "`r`n" + '"%release%\bun.exe" --no-env-file "--config=%release%\bunfig.toml" "%release%\clients\cli\main.ts" %* & call exit /b %%errorlevel%%' + "`r`n"
    $launcherBytes = [Text.Encoding]::ASCII.GetBytes($script)
    if (-not [IO.File]::Exists($launcher) -or [Convert]::ToBase64String([IO.File]::ReadAllBytes($launcher)) -cne [Convert]::ToBase64String($launcherBytes)) {
        [IO.File]::WriteAllBytes($launcher, $launcherBytes)
    }
    Write-Host "Installed $build"
    Write-Host "Launcher: $launcher"
    Set-UserPath $bin
    if ($desktop -ne 'no') { Write-Host 'The Vera desktop app is not available on Windows yet.' }
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    if ($PSCommandPath) { exit 1 }
    return
} finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
}
