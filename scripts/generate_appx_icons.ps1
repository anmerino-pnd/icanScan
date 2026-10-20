Add-Type -AssemblyName System.Drawing

$RepoRoot = Split-Path -Parent $PSScriptRoot
$srcPath = Join-Path $RepoRoot 'frontend\electron\icon.png'
$outDir = Join-Path $RepoRoot 'frontend\electron\appx'

function Generate-Icon($name, $w, $h, $drawW, $drawH) {
    $destPath = Join-Path $outDir $name
    $srcImg = [System.Drawing.Image]::FromFile($srcPath)
    $newImg = New-Object System.Drawing.Bitmap($w, $h)
    $graph = [System.Drawing.Graphics]::FromImage($newImg)
    $graph.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    
    # Fill transparent background
    $graph.Clear([System.Drawing.Color]::Transparent)

    # Calculate center position
    $x = ($w - $drawW) / 2
    $y = ($h - $drawH) / 2
    
    $graph.DrawImage($srcImg, $x, $y, $drawW, $drawH)
    $newImg.Save($destPath, [System.Drawing.Imaging.ImageFormat]::Png)
    $graph.Dispose()
    $newImg.Dispose()
    $srcImg.Dispose()
    Write-Host "Generated $name ($w x $h)"
}

Generate-Icon 'StoreLogo.png' 50 50 50 50
Generate-Icon 'Square150x150Logo.png' 150 150 150 150
Generate-Icon 'Square44x44Logo.png' 44 44 44 44
Generate-Icon 'LargeTile.png' 310 310 310 310
Generate-Icon 'SmallTile.png' 71 71 71 71
Generate-Icon 'Wide310x150Logo.png' 310 150 150 150
Generate-Icon 'SplashScreen.png' 620 300 300 300
# NOTE: Do NOT generate BadgeLogo.png — electron-builder injects <uap:LockScreen> when BadgeLogo.png
# is present, which fails Windows AppX deployment (0x80080204) unless a backgroundTasks extension is declared.
