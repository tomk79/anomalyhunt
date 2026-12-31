#!/bin/bash
# Windows の操作役とテスト用アプリを、Windows のないところで、コンパイルできるか検査します（動かしはしません）。Docker が要ります
set -euo pipefail
cd "$(dirname "$0")/../.."
docker run --rm -v "$PWD/native/windows:/helper:ro" -v "$PWD/test/native/windows:/app:ro" -v anomalyhunt-nuget:/root/.nuget mcr.microsoft.com/dotnet/sdk:8.0 bash -c '
  export DOTNET_NOLOGO=1 DOTNET_CLI_TELEMETRY_OPTOUT=1
  # LangVersion 5 は、Windows に始めから入っているコンパイラーと同じ文法
  project() { mkdir -p "/w/$1"; cat > "/w/$1/$1.csproj" <<X
<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net48</TargetFramework><LangVersion>5</LangVersion><OutputType>Exe</OutputType><EnableDefaultItems>false</EnableDefaultItems><GenerateAssemblyInfo>false</GenerateAssemblyInfo><GenerateTargetFrameworkAttribute>false</GenerateTargetFrameworkAttribute><ImplicitUsings>disable</ImplicitUsings>$4</PropertyGroup>
<ItemGroup><Compile Include="$2"/>$3<PackageReference Include="Microsoft.NETFramework.ReferenceAssemblies" Version="1.0.3" PrivateAssets="all"/></ItemGroup></Project>
X
  (cd "/w/$1" && dotnet build -v q --nologo 2>&1); }
  ref() { for n in "$@"; do printf "<Reference Include=\"%s\"/>" "$n"; done; }
  project helper /helper/helper.cs "$(ref UIAutomationClient UIAutomationTypes WindowsBase System.Web.Extensions System.Drawing)" "<ApplicationManifest>/helper/helper.manifest</ApplicationManifest>" > /tmp/a & a=$!
  project app /app/app.cs "$(ref System.Windows.Forms System.Drawing)<PackageReference Include=\"Microsoft.Web.WebView2\" Version=\"1.0.2903.40\"/>" "" > /tmp/b & b=$!
  code=0; wait $a || code=1; wait $b || code=1; cat /tmp/a /tmp/b | sort -u; exit $code'
