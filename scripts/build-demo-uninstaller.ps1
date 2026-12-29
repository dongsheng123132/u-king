# 生成可单独拷到 U 盘/桌面的「U-King 演示卸载工具.exe」。
# 它与主程序共用清理后端，但只显示演示清场页面；不需要安装。
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

$oldDemo = $env:VITE_UKING_DEMO_UNINSTALLER
$oldTarget = $env:CARGO_TARGET_DIR
Push-Location $root
try {
  # 前端资源和 Rust 可执行文件都用专用目录，避免覆盖普通版构建。
  $env:VITE_UKING_DEMO_UNINSTALLER = "1"
  $env:CARGO_TARGET_DIR = Join-Path $root 'src-tauri/target/demo-uninstaller'
  pnpm tauri build --config scripts/tauri.demo.json --features demo-uninstaller --no-bundle
  if ($LASTEXITCODE -ne 0) { throw "Demo uninstaller build failed." }

  $outDir = Join-Path $root 'dist-demo-uninstaller'
  New-Item -ItemType Directory -Force -Path $outDir | Out-Null
  Copy-Item -LiteralPath (Join-Path $env:CARGO_TARGET_DIR 'release/u-king-mini.exe') `
    -Destination (Join-Path $outDir 'U-King-演示卸载工具.exe') -Force
  Write-Host "已生成：$(Join-Path $outDir 'U-King-演示卸载工具.exe')"
}
finally {
  $env:CARGO_TARGET_DIR = $oldTarget
  $env:VITE_UKING_DEMO_UNINSTALLER = $oldDemo
  Pop-Location
}
