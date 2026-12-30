#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/frontend/android"

if [ -z "${JAVA_HOME:-}" ] && [ -d "/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home" ]; then
  export JAVA_HOME="/opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home"
  export PATH="$JAVA_HOME/bin:$PATH"
fi

if ! command -v java >/dev/null 2>&1; then
  echo "❌ ยังไม่ได้ติดตั้ง Java JDK (ต้องการ JDK 21 สำหรับ Gradle/Android)"
  echo "   ติดตั้งบน macOS ด้วย Homebrew: brew install openjdk@21"
  exit 1
fi

if [ -z "${ANDROID_HOME:-}" ] && [ -d "$HOME/Library/Android/sdk" ]; then
  export ANDROID_HOME="$HOME/Library/Android/sdk"
fi

if [ -z "${ANDROID_HOME:-}" ]; then
  echo "❌ ยังไม่พบ Android SDK (ANDROID_HOME)"
  exit 1
fi

echo "▶ Building ช่วยจัด (ChuaiJad) Android APK..."
cd "$ANDROID_DIR"
./gradlew assembleDebug

APK_PATH="$ANDROID_DIR/app/build/outputs/apk/debug/app-debug.apk"
OUT_APK="$ROOT_DIR/ช่วยจัด.apk"
if [ -f "$APK_PATH" ]; then
  cp "$APK_PATH" "$OUT_APK"
  rm -f "$ROOT_DIR/DimePortfolio.apk"
  echo "✅ สร้าง APK สำเร็จ:"
  echo "   - $APK_PATH"
  echo "   - $OUT_APK ($(du -h "$OUT_APK" | awk '{print $1}'))"
fi
