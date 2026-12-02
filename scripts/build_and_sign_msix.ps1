# Script completo para generar iconos validos, compilar Backend + Frontend + AppX/MSIX, validar AppxManifest y firmar
$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$pkgJson = Get-Content (Join-Path $RepoRoot "frontend\package.json") -Raw | ConvertFrom-Json
$appVersion = $pkgJson.version

Write-Host "=== Paso 1: Regenerar recursos visuales AppX (sin BadgeLogo.png) [v$appVersion] ===" -ForegroundColor Cyan
& "$PSScriptRoot\generate_appx_icons.ps1"

Write-Host "=== Paso 2: Compilar Backend (PyInstaller) + Frontend (Vite) + AppX (electron-builder) ===" -ForegroundColor Cyan
Push-Location "$RepoRoot\frontend"
try {
    npm run build:store
    if ($LASTEXITCODE -ne 0) { throw "Error durante npm run build:store" }
} finally {
    Pop-Location
}

$appxPath = Join-Path $RepoRoot "frontend\dist-app\iCanScan Studio $appVersion.appx"
$msixPath = Join-Path $RepoRoot "frontend\dist-app\iCanScan Studio $appVersion.msix"

Write-Host "=== Paso 3: Validar que AppxManifest.xml no contenga LockScreen invalido ===" -ForegroundColor Cyan
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [System.IO.Compression.ZipFile]::OpenRead($appxPath)
$entry = $zip.Entries | Where-Object { $_.FullName -eq "AppxManifest.xml" }
$reader = New-Object System.IO.StreamReader($entry.Open())
$manifest = $reader.ReadToEnd()
$reader.Close()
$zip.Dispose()

if ($manifest -match "LockScreen") {
    throw "ERROR CRITICO: AppxManifest.xml todavia contiene <uap:LockScreen>. Elimina BadgeLogo.png antes de continuar."
}
Write-Host "AppxManifest.xml validado correctamente (sin <uap:LockScreen>)." -ForegroundColor Green

Write-Host "=== Paso 4: Firmar paquete y generar copia .msix ===" -ForegroundColor Cyan
$signtool = "C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe"
$certThumbprint = "7E56D85EB14702C8247B343740A7BDE89B3E90AA"
if (Test-Path $signtool) {
    & $signtool sign /fd sha256 /sha1 $certThumbprint $appxPath
}
Copy-Item $appxPath $msixPath -Force

Write-Host "`nPaquetes v$appVersion listos para Microsoft Partner Center y prueba local:" -ForegroundColor Green
Get-Item $appxPath, $msixPath | Select-Object Name, @{Name="SizeMB";Expression={[math]::Round($_.Length / 1MB, 2)}}, FullName | Format-Table -AutoSize
