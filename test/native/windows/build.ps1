# Windows のテスト用アプリを、始めから入っている C# のコンパイラーでビルドします。WebView2 の部品だけ、NuGet から取り寄せます
$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'
$out = Join-Path $PSScriptRoot '..\..\.tmp\native\windows'; $kit = Join-Path $PSScriptRoot '..\..\.tmp\webview2'
if (Test-Path $out) { Remove-Item $out -Recurse -Force }; New-Item $out -ItemType Directory -Force | Out-Null
if (-not (Test-Path "$kit\lib")) {
  New-Item $kit -ItemType Directory -Force | Out-Null; [Net.ServicePointManager]::SecurityProtocol = 'Tls12'
  Invoke-WebRequest 'https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.2903.40' -OutFile "$kit\kit.zip" -UseBasicParsing; Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path (Resolve-Path $kit) 'kit.zip'), (Join-Path (Resolve-Path $kit) 'open')); Move-Item "$kit\open\lib", "$kit\open\runtimes" $kit  # Expand-Archive は、PowerShell 7 から呼ばれると動かない
}
Copy-Item "$kit\lib\net462\Microsoft.Web.WebView2.Core.dll", "$kit\lib\net462\Microsoft.Web.WebView2.WinForms.dll" $out; Copy-Item "$kit\runtimes" $out -Recurse
# 画面は macOS のものと共通。Swift の文字列から取り出し、逆斜線を1つに戻す
$page = ([IO.File]::ReadAllText((Join-Path $PSScriptRoot '..\macos\main.swift')) -split '"""')[1].Replace('\\', '\'); [IO.File]::WriteAllText((Join-Path $out 'page.html'), $page, (New-Object Text.UTF8Encoding $false))
$csc = @('FrameworkArm64', 'Framework64', 'Framework') | ForEach-Object { Join-Path $env:SystemRoot "Microsoft.NET\$_\v4.0.30319\csc.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
& $csc /nologo /codepage:65001 /utf8output /target:winexe "/out:$out\Fixture.exe" "/reference:$out\Microsoft.Web.WebView2.Core.dll" "/reference:$out\Microsoft.Web.WebView2.WinForms.dll" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll (Join-Path $PSScriptRoot 'app.cs')
if ($LASTEXITCODE) { exit $LASTEXITCODE }
