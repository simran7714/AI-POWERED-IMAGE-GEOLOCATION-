param(
    [string]$TargetPath = (Split-Path -Parent $PSScriptRoot)
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $TargetPath -PathType Container)) {
    throw "Target directory not found: $TargetPath"
}

$resolvedTarget = (Resolve-Path -LiteralPath $TargetPath).Path
$folderName = Split-Path -Leaf $resolvedTarget

$syncSettings = [ordered]@{
    "files.autoSave" = "afterDelay"
    "files.autoSaveDelay" = 1000
    "git.autorefresh" = $true
    "files.watcherExclude" = [ordered]@{
        "**/.git/objects/**" = $true
        "**/.git/subtree-cache/**" = $true
        "**/node_modules/**" = $true
        "**/.venv/**" = $true
        "**/dist/**" = $true
        "**/__pycache__/**" = $true
    }
}

function Merge-ObjectSettings {
    param(
        [hashtable]$Base,
        [psobject]$Existing
    )
    $result = [ordered]@{}
    if ($Existing) {
        foreach ($prop in $Existing.PSObject.Properties) {
            $result[$prop.Name] = $prop.Value
        }
    }
    foreach ($key in $Base.Keys) {
        if ($key -eq "files.watcherExclude" -and $result.Contains($key) -and $result[$key] -is [psobject]) {
            $mergedExcludes = [ordered]@{}
            foreach ($p in $result[$key].PSObject.Properties) {
                $mergedExcludes[$p.Name] = $p.Value
            }
            foreach ($exKey in $Base[$key].Keys) {
                $mergedExcludes[$exKey] = $Base[$key][$exKey]
            }
            $result[$key] = $mergedExcludes
        } else {
            $result[$key] = $Base[$key]
        }
    }
    return $result
}

$vscodeDir = Join-Path $resolvedTarget ".vscode"
if (-not (Test-Path -LiteralPath $vscodeDir)) {
    New-Item -ItemType Directory -Path $vscodeDir -Force | Out-Null
}

$settingsPath = Join-Path $vscodeDir "settings.json"
$existingSettings = $null
if (Test-Path -LiteralPath $settingsPath) {
    $raw = Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8
    if ($raw.Trim()) {
        $existingSettings = $raw | ConvertFrom-Json
    }
}
$mergedSettings = Merge-ObjectSettings -Base $syncSettings -Existing $existingSettings
$mergedSettings | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $settingsPath -Encoding UTF8

$workspaceFiles = Get-ChildItem -LiteralPath $resolvedTarget -Filter "*.code-workspace" -File -ErrorAction SilentlyContinue
if (-not $workspaceFiles) {
    $workspacePath = Join-Path $resolvedTarget "$folderName.code-workspace"
    $workspaceObj = [ordered]@{
        "folders" = @([ordered]@{ "path" = "." })
        "settings" = $syncSettings
    }
    $workspaceObj | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $workspacePath -Encoding UTF8
    Write-Host "Configured: $settingsPath and $workspacePath"
} else {
    foreach ($wf in $workspaceFiles) {
        $rawWs = Get-Content -LiteralPath $wf.FullName -Raw -Encoding UTF8
        $wsObj = if ($rawWs.Trim()) { $rawWs | ConvertFrom-Json } else { [pscustomobject]@{} }
        $wsMap = [ordered]@{}
        foreach ($prop in $wsObj.PSObject.Properties) {
            $wsMap[$prop.Name] = $prop.Value
        }
        if (-not $wsMap.Contains("folders")) {
            $wsMap["folders"] = @([ordered]@{ "path" = "." })
        }
        $existingWsSettings = if ($wsMap.Contains("settings")) { $wsMap["settings"] } else { $null }
        $wsMap["settings"] = Merge-ObjectSettings -Base $syncSettings -Existing $existingWsSettings
        $wsMap | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $wf.FullName -Encoding UTF8
        Write-Host "Configured: $settingsPath and $($wf.FullName)"
    }
}
