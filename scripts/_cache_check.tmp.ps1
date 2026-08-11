$cacheDir = Join-Path $env:LOCALAPPDATA "electron\Cache"
$cacheDirLower = Join-Path $env:LOCALAPPDATA "electron\cache"
Write-Host "=== 大写 Cache 目录: $cacheDir ==="
if (Test-Path $cacheDir) {
    Get-ChildItem $cacheDir | ForEach-Object { Write-Host ("  " + $_.Name + "  " + [math]::Round($_.Length/1MB, 1) + "MB") }
} else {
    Write-Host "  不存在"
}
Write-Host "=== 小写 cache 目录: $cacheDirLower ==="
if (Test-Path $cacheDirLower) {
    Get-ChildItem $cacheDirLower | ForEach-Object { Write-Host ("  " + $_.Name + "  " + [math]::Round($_.Length/1MB, 1) + "MB") }
} else {
    Write-Host "  不存在"
}

$proj = "C:\Users\ShaoDe\Desktop\Github_Project\Electron_HELLDIVERS2_QuickStratagemTool"
$ep = Join-Path $proj "node_modules\electron\package.json"
Write-Host "=== node_modules/electron 版本 ==="
if (Test-Path $ep) {
    $ver = (Get-Content -Encoding UTF8 $ep | ConvertFrom-Json).version
    Write-Host "  版本: $ver"
} else {
    Write-Host "  未安装到 node_modules"
}
$exe = Join-Path $proj "node_modules\electron\dist\electron.exe"
Write-Host "=== node_modules/electron/dist/electron.exe ==="
if (Test-Path $exe) { Write-Host "  存在" } else { Write-Host "  不存在" }

Write-Host "=== ELECTRON_CACHE 环境变量 ==="
if ($env:ELECTRON_CACHE) { Write-Host "  =$env:ELECTRON_CACHE" } else { Write-Host "  未设置" }
