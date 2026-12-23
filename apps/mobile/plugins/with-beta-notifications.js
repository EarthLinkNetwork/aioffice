// Expo は expo-notifications を依存関係から再検出する。全 mod の書込み後に
// 社内βの署名対象からだけ APNs 権限を外す。
const fs = require('node:fs');
function withoutPush({ 'aps-environment': ignored, ...rest }) {
  return rest;
}

module.exports = config => {
  const { IOSConfig, withFinalizedMod } = require('expo/config-plugins');
  const plist = require('@expo/plist').default;
  return withFinalizedMod(config, ['ios', mod => {
    if (!mod.extra?.beta) throw Error('β以外には適用できません');
    const file = IOSConfig.Entitlements.getEntitlementsPath(mod.modRequest.projectRoot);
    if (!file) throw Error('署名対象を確認してください');
    const entitlements = plist.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, plist.build(withoutPush(entitlements)));
    return mod;
  }]);
};
module.exports.withoutPush = withoutPush;
