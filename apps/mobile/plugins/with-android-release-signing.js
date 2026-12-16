// with-android-release-signing — Android の release の build を、Play に上げる upload の鍵で署名する。
// Expo の雛形は release も debug の鍵で署名する（Play は受け付けない）。android/ は prebuild で毎回作り直すので、この plugin で入れる。
// 鍵の場所と合言葉は gradle の project property（環境変数 ORG_GRADLE_PROJECT_AIOFFICE_UPLOAD_*）から読む。repo・argv には置かない
// （scripts/android-local-publish.sh が環境変数の鍵から渡す）。property が無い時は release の build を止める（debug の鍵で黙って作らない）。
// 型が変わって当てられない時は止める（黙って抜けない）。
const MARK = '// with-android-release-signing';
const RELEASE_CONFIG = `
        release { ${MARK}
            if (findProperty('AIOFFICE_UPLOAD_STORE_FILE')) {
                storeFile file(findProperty('AIOFFICE_UPLOAD_STORE_FILE'))
                storePassword findProperty('AIOFFICE_UPLOAD_STORE_PASSWORD')
                keyAlias findProperty('AIOFFICE_UPLOAD_KEY_ALIAS')
                keyPassword findProperty('AIOFFICE_UPLOAD_KEY_PASSWORD')
            }
        }`;
const GUARD = `
// ${MARK}: release を upload の鍵なしで作らない（名前に release を含む task なら subproject も止める。./gradlew build のように debug と release を両方作る task も止まる）
gradle.taskGraph.whenReady { graph ->
    if (graph.allTasks.any { it.name.toLowerCase().contains('release') } && !findProperty('AIOFFICE_UPLOAD_STORE_FILE')) {
        throw new GradleException('AIOFFICE_UPLOAD_STORE_FILE がありません。scripts/android-local-publish.sh から build してください')
    }
}
`;

function apply(src) {
  if (src.includes(MARK)) return src;
  const debugBlock = /(signingConfigs\s*\{\s*debug\s*\{[^}]*\})/;
  if (!debugBlock.test(src)) throw new Error('with-android-release-signing: signingConfigs.debug が見つかりません');
  let out = src.replace(debugBlock, `$1${RELEASE_CONFIG}`);
  const releaseUse = /(buildTypes\s*\{[\s\S]*?release\s*\{[\s\S]*?)signingConfig signingConfigs\.debug/;
  if (!releaseUse.test(out)) throw new Error('with-android-release-signing: buildTypes.release の signingConfig が見つかりません');
  out = out.replace(releaseUse, '$1signingConfig signingConfigs.release');
  return out + GUARD;
}

module.exports = function withAndroidReleaseSigning(config) {
  const { withAppBuildGradle } = require('expo/config-plugins'); // 試験で apply だけ読めるよう、ここで読む
  return withAppBuildGradle(config, c => {
    if (c.modResults.language !== 'groovy') throw new Error('with-android-release-signing: build.gradle が groovy ではありません');
    c.modResults.contents = apply(c.modResults.contents);
    return c;
  });
};
module.exports.apply = apply;
