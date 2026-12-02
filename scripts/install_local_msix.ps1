# Script para habilitar Sideloading en Windows, confiar en el certificado local e instalar el paquete MSIX/AppX de iCanScan Studio
$ErrorActionPreference = "Stop"

$RepoRoot = Split-Path -Parent $PSScriptRoot
$pkgJson = Get-Content (Join-Path $RepoRoot "frontend\package.json") -Raw | ConvertFrom-Json
$appVersion = $pkgJson.version

$certThumbprint = "7E56D85EB14702C8247B343740A7BDE89B3E90AA"
$appxPath = Join-Path $RepoRoot "frontend\dist-app\iCanScan Studio $appVersion.appx"
$msixPath = Join-Path $RepoRoot "frontend\dist-app\iCanScan Studio $appVersion.msix"
$signtool = "C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe"

Write-Host "=== 1. Verificando paquete compilado v$appVersion y firma digital ===" -ForegroundColor Cyan
if (-not (Test-Path $appxPath)) {
    throw "No se encontro el archivo AppX en: $appxPath"
}

$sig = Get-AuthenticodeSignature $appxPath
if ($sig.Status -eq "NotSigned" -and (Test-Path $signtool)) {
    Write-Host "Firmando $appxPath con certificado $certThumbprint..." -ForegroundColor Yellow
    & $signtool sign /fd sha256 /sha1 $certThumbprint $appxPath
}
Copy-Item $appxPath $msixPath -Force

$isAdmin = ([Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

$unlockKey = "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock"
$policyKey = "HKLM:\SOFTWARE\Policies\Microsoft\Windows\Appx"

$policyAllow = (Get-ItemProperty -Path $policyKey -Name "AllowAllTrustedApps" -ErrorAction SilentlyContinue).AllowAllTrustedApps
$unlockAllow = (Get-ItemProperty -Path $unlockKey -Name "AllowAllTrustedApps" -ErrorAction SilentlyContinue).AllowAllTrustedApps
$hasRootCert = Test-Path "Cert:\LocalMachine\Root\$certThumbprint"

if (($policyAllow -ne 1) -or ($unlockAllow -ne 1) -or (-not $hasRootCert)) {
    if ($isAdmin) {
        Write-Host "=== 2. Aplicando politicas de Sideloading y certificado en LocalMachine (Modo Administrador) ===" -ForegroundColor Cyan
        $cert = Get-Item "Cert:\CurrentUser\My\$certThumbprint" -ErrorAction SilentlyContinue
        if (-not $cert) { $cert = Get-Item "Cert:\LocalMachine\TrustedPeople\$certThumbprint" -ErrorAction SilentlyContinue }
        if ($cert) {
            $storeRoot = New-Object System.Security.Cryptography.X509Certificates.X509Store("Root", "LocalMachine")
            $storeRoot.Open("ReadWrite")
            $storeRoot.Add($cert)
            $storeRoot.Close()

            $storeTP = New-Object System.Security.Cryptography.X509Certificates.X509Store("TrustedPeople", "LocalMachine")
            $storeTP.Open("ReadWrite")
            $storeTP.Add($cert)
            $storeTP.Close()
        }
        if (-not (Test-Path $unlockKey)) { New-Item -Path $unlockKey -Force | Out-Null }
        Set-ItemProperty -Path $unlockKey -Name "AllowAllTrustedApps" -Value 1 -Type DWord
        Set-ItemProperty -Path $unlockKey -Name "AllowDevelopmentWithoutDevLicense" -Value 1 -Type DWord

        if (-not (Test-Path $policyKey)) { New-Item -Path $policyKey -Force | Out-Null }
        Set-ItemProperty -Path $policyKey -Name "AllowAllTrustedApps" -Value 1 -Type DWord
        Set-ItemProperty -Path $policyKey -Name "AllowDevelopmentWithoutDevLicense" -Value 1 -Type DWord
    } else {
        Write-Host "=== 2. Solicitando permisos de Administrador (UAC) para habilitar Sideloading ===" -ForegroundColor Yellow
        $elevatedCmd = @"
`$cert = Get-Item 'Cert:\CurrentUser\My\$certThumbprint' -ErrorAction SilentlyContinue
if (-not `$cert) { `$cert = Get-Item 'Cert:\LocalMachine\TrustedPeople\$certThumbprint' -ErrorAction SilentlyContinue }
if (`$cert) {
    `$storeRoot = New-Object System.Security.Cryptography.X509Certificates.X509Store('Root', 'LocalMachine')
    `$storeRoot.Open('ReadWrite')
    `$storeRoot.Add(`$cert)
    `$storeRoot.Close()
    `$storeTP = New-Object System.Security.Cryptography.X509Certificates.X509Store('TrustedPeople', 'LocalMachine')
    `$storeTP.Open('ReadWrite')
    `$storeTP.Add(`$cert)
    `$storeTP.Close()
}
if (-not (Test-Path '$unlockKey')) { New-Item -Path '$unlockKey' -Force | Out-Null }
Set-ItemProperty -Path '$unlockKey' -Name 'AllowAllTrustedApps' -Value 1 -Type DWord
Set-ItemProperty -Path '$unlockKey' -Name 'AllowDevelopmentWithoutDevLicense' -Value 1 -Type DWord
if (-not (Test-Path '$policyKey')) { New-Item -Path '$policyKey' -Force | Out-Null }
Set-ItemProperty -Path '$policyKey' -Name 'AllowAllTrustedApps' -Value 1 -Type DWord
Set-ItemProperty -Path '$policyKey' -Name 'AllowDevelopmentWithoutDevLicense' -Value 1 -Type DWord
"@
        $bytes = [System.Text.Encoding]::Unicode.GetBytes($elevatedCmd)
        $encoded = [Convert]::ToBase64String($bytes)
        Start-Process powershell.exe -Verb RunAs -ArgumentList "-NoProfile -ExecutionPolicy Bypass -EncodedCommand $encoded" -Wait
    }
}

Write-Host "=== 3. Instalando paquete iCanScan Studio $appVersion localmente con Add-AppxPackage ===" -ForegroundColor Cyan
Get-AppxPackage -Name "AngelMerino.iCanScan" -ErrorAction SilentlyContinue | Remove-AppxPackage -ErrorAction SilentlyContinue
Add-AppxPackage -Path $appxPath -ForceApplicationShutdown

$installed = Get-AppxPackage -Name "AngelMerino.iCanScan"
if ($installed) {
    Write-Host "`nINSTALACION EXITOSA!" -ForegroundColor Green
    $installed | Select-Object Name, PackageFullName, Version, InstallLocation, SignatureKind, Status | Format-List
} else {
    throw "No se encontro el paquete instalado despues de ejecutar Add-AppxPackage."
}
