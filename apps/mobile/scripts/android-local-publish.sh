#!/usr/bin/env bash
#
# android-local-publish.sh — Expo / EAS を使わず、手元の Mac の gradle で AAB を作り、Google Play の内部テストへ出す。
# iPhone の ios-local-publish.sh（TestFlight）と同じ役目の Android 版。
#
# 前提: JDK 17（brew install openjdk@17）・Android SDK（brew install --cask android-commandlinetools・platforms;android-36・build-tools）
# 鍵と資格は環境変数で受ける（値は画面・argv に出さない。秘密の保管庫から子のプロセスへ渡す形で呼ぶ）:
#   AIOFFICE_ANDROID_KEYSTORE_BASE64・AIOFFICE_ANDROID_KEYSTORE_PASSWORD・AIOFFICE_ANDROID_KEY_PASSWORD・AIOFFICE_ANDROID_KEY_ALIAS（upload の鍵・必須）
#   AIOFFICE_ANDROID_GOOGLE_SERVICES_JSON（Firebase の google-services.json の中身・push に必須。無い時は --allow-no-push を付けた時だけ push の無い版を作る）
#   AIOFFICE_ANDROID_TESTERS_GROUP（内部テストのテスターにする Google グループのメール・任意。play-upload.mjs の --testers-group に渡す）
#   GOOGLE_PLAY_SERVICE_ACCOUNT_JSON（Play に上げる service account・任意。無ければ AAB を作って止まり、Play Console の画面で上げる）
# 版: app.json の expo.version（versionName）と expo.android.versionCode（major×1,000,000＋minor×1,000＋patch）を上げてから流す。
# 使い方: <保管庫から環境変数を渡す命令> -- scripts/android-local-publish.sh [--status completed|draft] [--lang ja-JP] [--allow-no-push]
set -euo pipefail
# 本体を { } で囲む: bash は囲みを全部読んでから動くので、流している最中に script を編集しても読み取りがずれない（2026-11-29 に 2 回壊れた）
{
cd "$(dirname "$0")/.."
node ../../scripts/check-lifecycle.mjs
node_modules/.bin/tsc --noEmit
APP_DIR="$(pwd)"
# push（FCM）の設定ファイル。app.config.js がある時だけ組み込む。どの照らしで止まっても消えるよう、最初に後始末を張って前の回の残りを消す
# （kill などで片付かずに残った物を、push の無い版に紛れ込ませない・会社ごとの値を手元に残さない）
GSERV="$APP_DIR/google-services.json"
trap 'rm -f "$GSERV"' EXIT
rm -f "$GSERV"
STATUS="completed"
LANG_NOTES="ja-JP"
ALLOW_NO_PUSH=0
while [ $# -gt 0 ]; do
  case "$1" in
    --status) [ $# -ge 2 ] || { echo "--status には completed か draft を付けてください"; exit 2; }; STATUS="$2"; shift 2 ;;
    --allow-no-push) ALLOW_NO_PUSH=1; shift ;;
    --lang) [ $# -ge 2 ] || { echo "--lang には言語（例 ja-JP）を付けてください"; exit 2; }; LANG_NOTES="$2"; shift 2 ;;
    *) echo "知らない引数です: $1（使えるのは --status completed|draft・--lang <言語>・--allow-no-push）"; exit 2 ;;
  esac
done
[ "$STATUS" = "completed" ] || [ "$STATUS" = "draft" ] || { echo "--status は completed か draft"; exit 2; }
[[ "$LANG_NOTES" =~ ^[a-z]{2,3}(-[A-Z]{2})?$ ]] || { echo "--lang の形が違います: ${LANG_NOTES}（例 ja-JP）"; exit 2; }
for v in AIOFFICE_ANDROID_KEYSTORE_BASE64 AIOFFICE_ANDROID_KEYSTORE_PASSWORD AIOFFICE_ANDROID_KEY_PASSWORD AIOFFICE_ANDROID_KEY_ALIAS; do
  [ -n "${!v:-}" ] || { echo "$v がありません。upload の鍵を秘密の保管庫から環境変数で渡してください"; exit 1; }
done

export JAVA_HOME="${JAVA_HOME_17:-/opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home}"
export ANDROID_HOME="${ANDROID_HOME:-/opt/homebrew/share/android-commandlinetools}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
[ -x "$JAVA_HOME/bin/java" ] || { echo "JDK 17 がありません: $JAVA_HOME"; exit 1; }
[ -d "$ANDROID_HOME/platforms" ] || { echo "Android SDK がありません: $ANDROID_HOME"; exit 1; }
# 出力の照らし（jar verified・SHA256:）は英語の文言で行うので、OS の言語に依らず英語に固定する
JOPT=(-J-Duser.language=en -J-Duser.country=US)

APP_NAME="$(node -p "require('./app.json').expo.name")"
VERSION="$(node -p "require('./app.json').expo.version")"
CODE="$(node -p "require('./app.json').expo.android.versionCode")"
WANT="$(node -p "const [a,b,c]='$VERSION'.split('.').map(Number); a*1e6+b*1e3+c")"
[ "$CODE" = "$WANT" ] || { echo "versionCode ($CODE) が version $VERSION から決まる値 ($WANT) と違います"; exit 1; }
echo "### 1/4 版: $VERSION (versionCode $CODE) ###"

# push（FCM）の設定を書き出す（後始末は先頭で張った trap）
if [ -n "${AIOFFICE_ANDROID_GOOGLE_SERVICES_JSON:-}" ]; then
  (umask 077; printf "%s" "$AIOFFICE_ANDROID_GOOGLE_SERVICES_JSON" > "$GSERV")
  node -e "const j=require(process.argv[1]);if(!(j.client||[]).some(c=>c.client_info?.android_client_info?.package_name==='jp.ne.eln.aioffice'))process.exit(1)" "$GSERV" \
    || { echo "AIOFFICE_ANDROID_GOOGLE_SERVICES_JSON に package jp.ne.eln.aioffice のアプリがありません"; exit 1; }
  echo "push（FCM）の設定を組み込みます"
elif [ "$ALLOW_NO_PUSH" = 1 ]; then
  echo "注意: AIOFFICE_ANDROID_GOOGLE_SERVICES_JSON が無いので、push 通知が届かない版を作ります（--allow-no-push）"
else
  echo "AIOFFICE_ANDROID_GOOGLE_SERVICES_JSON がありません。push が届かない版を作る時だけ --allow-no-push を付けてください"; exit 1
fi

echo "### 2/4 expo prebuild (android 再生成) ###"
SPEECH_ANDROID_ONLY=1 node scripts/prepare-speech.mjs
CI=1 npx expo prebuild -p android --clean --no-install
# 長い build の前に、prebuild が app.json の versionCode をそのまま入れたかを照らす（行の終わりまで一致）
grep -qE "^[[:space:]]*versionCode ${CODE}[[:space:]]*$" android/app/build.gradle || { echo "build.gradle の versionCode が $CODE ではありません"; exit 1; }

echo "### 3/4 gradle bundleRelease（upload の鍵で署名）###"
# 鍵は一時のファイルにだけ置く（終わりと中断の時に消す）。合言葉は gradle の property を環境変数で渡す（argv に出さない）
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK" "$GSERV"' EXIT
trap 'rm -rf "$WORK" "$GSERV"; echo "中断しました。上げていません"; exit 130' INT TERM HUP
(umask 077; printf "%s" "$AIOFFICE_ANDROID_KEYSTORE_BASE64" | base64 -d > "$WORK/upload.jks")
AAB_BUILT="$APP_DIR/android/app/build/outputs/bundle/release/app-release.aab"
(
  export ORG_GRADLE_PROJECT_AIOFFICE_UPLOAD_STORE_FILE="$WORK/upload.jks"
  export ORG_GRADLE_PROJECT_AIOFFICE_UPLOAD_STORE_PASSWORD="$AIOFFICE_ANDROID_KEYSTORE_PASSWORD"
  export ORG_GRADLE_PROJECT_AIOFFICE_UPLOAD_KEY_PASSWORD="$AIOFFICE_ANDROID_KEY_PASSWORD"
  export ORG_GRADLE_PROJECT_AIOFFICE_UPLOAD_KEY_ALIAS="$AIOFFICE_ANDROID_KEY_ALIAS"
  cd android && NODE_ENV=production ./gradlew bundleRelease --no-daemon
)
[ -f "$AAB_BUILT" ] || { echo "AAB ができていません: $AAB_BUILT"; exit 1; }
# 中身の digest が署名と合うか（未署名は "jar is unsigned" で verified にならない。終了コードは未署名でも 0 なので出力で見る）
"$JAVA_HOME/bin/jarsigner" "${JOPT[@]}" -verify "$AAB_BUILT" | grep -q "^jar verified\." || { echo "AAB の署名の検証に通りません（中身が署名と合わないか未署名）"; exit 1; }
# 署名の持ち主: AAB の証明書の SHA-256 が upload の鍵の証明書と同じか
want="$("$JAVA_HOME/bin/keytool" "${JOPT[@]}" -list -v -keystore "$WORK/upload.jks" -alias "$AIOFFICE_ANDROID_KEY_ALIAS" -storepass:env AIOFFICE_ANDROID_KEYSTORE_PASSWORD | sed -n "s/^[[:space:]]*SHA256: //p" | head -1)" || { echo "upload の鍵を読めません（alias か合言葉が合いません）"; exit 1; }
got="$("$JAVA_HOME/bin/keytool" "${JOPT[@]}" -printcert -jarfile "$AAB_BUILT" | sed -n "s/^[[:space:]]*SHA256: //p" | head -1)"
[ -n "$want" ] && [ "$want" = "$got" ] || { echo "AAB の署名が upload の鍵と違います（AAB: ${got:-署名なし}）"; exit 1; }
echo "AAB の署名は upload の鍵です: $got"
# 次の prebuild --clean で消えないよう、版の名前を付けて android-dist/ に写す（.gitignore 済み）
mkdir -p "$APP_DIR/android-dist"
AAB="$APP_DIR/android-dist/aioffice-$VERSION-$CODE.aab"
cp "$AAB_BUILT" "$AAB"
echo "AAB: $AAB"

echo "### 4/4 Google Play の内部テストへ上げる ###"
trap 'echo "上げる途中で中断しました。Play Console の内部テストで状態を確かめてください"; exit 130' INT TERM HUP
if [ -n "${GOOGLE_PLAY_SERVICE_ACCOUNT_JSON:-}" ]; then
  node scripts/play-upload.mjs "$AAB" --track internal --status "$STATUS" --notes "$APP_NAME $VERSION ($CODE)" --lang "$LANG_NOTES" ${AIOFFICE_ANDROID_TESTERS_GROUP:+--testers-group "$AIOFFICE_ANDROID_TESTERS_GROUP"}
else
  echo "GOOGLE_PLAY_SERVICE_ACCOUNT_JSON がありません。Play Console の「テスト → 内部テスト → 新しいリリースを作成」で次のファイルを上げてください:"
  echo "  $AAB"
fi
exit
}
