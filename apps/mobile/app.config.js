// app.config.js — app.json に、build の時だけある設定を足す。
// Android の push（FCM）には Firebase のアプリの設定ファイル google-services.json が要る。会社ごとの値なので repo には置かず
// （.gitignore 済み）、scripts/android-local-publish.sh が環境変数から書き出した時だけ組み込む。無ければ push の無い build になる。
const fs = require('fs');
const path = require('path');

module.exports = ({ config }) => {
  const file = path.join(__dirname, 'google-services.json');
  if (!fs.existsSync(file)) return config;
  return { ...config, android: { ...config.android, googleServicesFile: './google-services.json' } };
};
