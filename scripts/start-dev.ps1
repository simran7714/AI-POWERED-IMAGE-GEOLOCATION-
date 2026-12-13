param(
    [switch]$BackendOnly,
    [switch]$FrontendOnly,
    [switch]$OpenBrowser
)

$ErrorActionPreference = "Stop"
$RootDir = Split-Path -Parent $PSScriptRoot

function Test-PortOpen {
    param([int]$Port)
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect("127.0.0.1", $Port, $null, $null)
        $connected = $async.AsyncWaitHandle.WaitOne(250, $false)
        if ($connected) {
            $client.EndConnect($async)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Resolve-PythonExe {
    $venvPython = Join-Path $RootDir ".venv\Scripts\python.exe"
    if (Test-Path -LiteralPath $venvPython) {
        return $venvPython
    }
    $pyCmd = Get-Command python -ErrorAction SilentlyContinue
    if ($pyCmd) {
        return $pyCmd.Source
    }
    throw "Python executable not found (.venv\Scripts\python.exe or python on PATH)."
}

if ($BackendOnly -and $FrontendOnly) {
    throw "Cannot combine -BackendOnly and -FrontendOnly."
}

$startBackend = -not $FrontendOnly
$startFrontend = -not $BackendOnly
$backendProc = $null
$browserWaiterProc = $null

Push-Location $RootDir
try {
    if ($startBackend) {
        if (Test-PortOpen -Port 5000) {
            Write-Host "[GeoLocate AI] Backend already running on http://127.0.0.1:5000 - reusing existing process." -ForegroundColor Yellow
        } else {
            $pythonExe = Resolve-PythonExe
            $env:PYTHONUNBUFFERED = "1"
            Write-Host "[GeoLocate AI] Starting Flask backend with $pythonExe ..." -ForegroundColor Cyan

            if ($BackendOnly) {
                & $pythonExe "backend/app.py"
                exit $LASTEXITCODE
            }

            $backendProc = Start-Process -FilePath $pythonExe -ArgumentList "backend/app.py" -WorkingDirectory $RootDir -NoNewWindow -PassThru
            for ($i = 0; $i -lt 40; $i++) {
                if ($backendProc.HasExited) {
                    throw "Flask backend exited unexpectedly with code $($backendProc.ExitCode)."
                }
                if (Test-PortOpen -Port 5000) {
                    break
                }
                Start-Sleep -Milliseconds 250
            }
        }
    }

    if ($startFrontend) {
        if (Test-PortOpen -Port 5173) {
            Write-Host "[GeoLocate AI] Frontend already running on http://localhost:5173 - reusing existing server." -ForegroundColor Yellow
            if ($OpenBrowser) {
                Start-Process "http://localhost:5173"
            }
            if ($backendProc -and -not $backendProc.HasExited) {
                Write-Host "[GeoLocate AI] Keeping newly started backend active. Press Ctrl+C to stop it." -ForegroundColor Cyan
                Wait-Process -Id $backendProc.Id
            }
        } else {
            if ($OpenBrowser) {
                $openScript = '$c = $null; for ($i = 0; $i -lt 60; $i++) { try { $c = New-Object System.Net.Sockets.TcpClient("127.0.0.1", 5173); $c.Close(); Start-Process "http://localhost:5173"; break } catch { Start-Sleep -Milliseconds 250 } }'
                $encodedOpen = [Convert]::ToBase64String([System.Text.Encoding]::Unicode.GetBytes($openScript))
                $browserWaiterProc = Start-Process -FilePath "powershell.exe" -ArgumentList @("-NoProfile", "-WindowStyle", "Hidden", "-EncodedCommand", $encodedOpen) -PassThru
            }
            Write-Host "[GeoLocate AI] Starting Vite frontend on http://localhost:5173 ..." -ForegroundColor Cyan
            & npm.cmd run dev
        }
    }
} finally {
    if ($browserWaiterProc -and -not $browserWaiterProc.HasExited) {
        Stop-Process -Id $browserWaiterProc.Id -Force -ErrorAction SilentlyContinue
    }
    if ($backendProc -and -not $backendProc.HasExited) {
        Write-Host "[GeoLocate AI] Stopping Flask backend (PID $($backendProc.Id))..." -ForegroundColor DarkGray
        Stop-Process -Id $backendProc.Id -Force -ErrorAction SilentlyContinue
    }
    Pop-Location
}
