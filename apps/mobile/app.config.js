// app.config.js — app.json に、build の時だけある設定を足す。
// Android の push（FCM）には Firebase のアプリの設定ファイル google-services.json が要る。会社ごとの値なので repo には置かず
// （.gitignore 済み）、scripts/android-local-publish.sh が環境変数から書き出した時だけ組み込む。無ければ push の無い build になる。
const fs = require('fs');
const path = require('path');

module.exports = ({ config }) => {
  if (process.env.AIOFFICE_INTERNAL_IOS === '1') {
    config = { ...config, extra: { ...config.extra, testFlightInternalOnly: true } };
  }
  if (process.env.AIOFFICE_BETA_IOS === '1') {
    const { 'aps-environment': aps, ...entitlements } = config.ios.entitlements;
    const { UIBackgroundModes: modes, ...infoPlist } = config.ios.infoPlist;
    return {
      ...config, name: config.name + ' β', icon: './assets/icon-beta.png',
      scheme: config.scheme + '-beta',
      ios: { ...config.ios, bundleIdentifier: config.ios.bundleIdentifier + '.beta', entitlements, infoPlist },
      extra: { ...config.extra, beta: true, testFlightInternalOnly: true },
      plugins: config.plugins.filter(p => (Array.isArray(p) ? p[0] : p) !== 'expo-notifications').concat('./plugins/with-beta-notifications'),
    };
  }
  const file = path.join(__dirname, 'google-services.json');
  if (!fs.existsSync(file)) return config;
  return { ...config, android: { ...config.android, googleServicesFile: './google-services.json' } };
};
