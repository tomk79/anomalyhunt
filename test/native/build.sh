#!/bin/bash
# テスト用の小さなアプリを、Xcode のプロジェクトも Gradle も使わずにビルドします。使い方: build.sh ios|android|android-release|macos|linux
set -euo pipefail
cd "$(dirname "$0")"; out="../.tmp/native/$1"; rm -rf "$out"; mkdir -p "$out"; out="$(cd "$out" && pwd)"
case "$1" in
  ios) app="$out/App.app"; mkdir "$app"; cp ios/Info.plist "$app/"
    xcrun -sdk iphonesimulator swiftc -parse-as-library -target "$(uname -m)-apple-ios16.0-simulator" ios/App.swift -o "$app/App"
    ext="$app/PlugIns/Widget.appex"; mkdir -p "$ext"; cp ios/Widget.plist "$ext/Info.plist"
    xcrun -sdk iphonesimulator swiftc -parse-as-library -application-extension -target "$(uname -m)-apple-ios17.0-simulator" ios/Widget.swift -Xlinker -e -Xlinker _NSExtensionMain -o "$ext/Widget"
    codesign -s - "$ext"; codesign -s - "$app" ;;
  macos) app="$out/Fixture.app/Contents"; mkdir -p "$app/MacOS"; cp macos/Info.plist "$app/"
    xcrun swiftc macos/main.swift -o "$app/MacOS/Fixture"; codesign -s - "$out/Fixture.app" ;;
  linux) cp linux/app.py "$out/Fixture"; chmod +x "$out/Fixture"
    # 画面は macOS のものと共通。Swift の文字列から取り出し、逆斜線を1つに戻す
    python3 -c 'import sys; sys.stdout.write(open("macos/main.swift", encoding="utf-8").read().split("\"\"\"")[1].replace("\\\\", "\\"))' > "$out/page.html" ;;
  android|android-release) sdk="${ANDROID_HOME:-$HOME/Library/Android/sdk}"; bt="$(ls -d "$sdk"/build-tools/* | sort -V | tail -1)"; jar="$(ls -d "$sdk"/platforms/android-[0-9]* | sort -V | tail -1)/android.jar"
    export JAVA_HOME="${JAVA_HOME:-$(/usr/libexec/java_home -v 11+)}"; PATH="$JAVA_HOME/bin:$PATH"
    # android-release は、配布用と同じく、外から中を読めないもの
    manifest="$out/AndroidManifest.xml"; if [ "$1" = android ]; then cp android/AndroidManifest.xml "$manifest"; else sed 's/ android:debuggable="true"//' android/AndroidManifest.xml > "$manifest"; fi
    javac -encoding UTF-8 -nowarn -source 11 -target 11 -classpath "$jar" -d "$out/classes" android/*.java 2>/dev/null
    "$bt/d8" --min-api 26 --lib "$jar" --output "$out" $(find "$out/classes" -name '*.class' | sed 's/\$/\\$/g' | tr -d '\\'); "$bt/aapt2" compile --dir android/res -o "$out/res.zip"
    "$bt/aapt2" link -I "$jar" --manifest "$manifest" -o "$out/raw.apk" "$out/res.zip"
    (cd "$out" && zip -q raw.apk classes.dex); "$bt/zipalign" -f 4 "$out/raw.apk" "$out/app.apk"
    keytool -genkeypair -keystore "$out/k.jks" -storepass anomalyhunt -alias k -keyalg RSA -validity 10000 -dname CN=anomalyhunt 2>/dev/null; "$bt/apksigner" sign --ks "$out/k.jks" --ks-pass pass:anomalyhunt "$out/app.apk" ;;
esac
