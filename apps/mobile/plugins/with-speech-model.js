const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {withPodfile,withXcodeProject,IOSConfig,withDangerousMod}=require('expo/config-plugins');
const name='office-ja.bin';
const digest='422f1ae452ade6f30a004d7e5c6a43195e4433bc370bf23fac9cc591f01a8898';
function model(root){
  const file=path.resolve(root,'.expo','speech',name);
  if(!fs.existsSync(file)||crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==digest)
    throw new Error('音声モデルが未配置、または内容が違います。node scripts/prepare-speech.mjs を実行してください');
  return file;
}
module.exports=config=>{
  config=withPodfile(config,c=>{
    const src=c.modResults.contents;
    const marker='use_expo_modules!';
    if(!src.includes(marker))throw Error('音声入力の組み込み先がありません');
    if(!src.includes("pod 'OfficeStream'"))c.modResults.contents=src.replace(marker,marker+"\n  pod 'OfficeStream', :path => '../.expo/speech/stream'");
    return c;
  });
  config=withXcodeProject(config,c=>{
    const project=c.modResults;
    const {projectRoot,platformProjectRoot}=c.modRequest;
    IOSConfig.XcodeUtils.ensureGroupRecursively(project,'Resources');
    IOSConfig.XcodeUtils.addResourceFileToGroup({filepath:path.relative(platformProjectRoot,model(projectRoot)),groupName:'Resources',project,isBuildFile:true});
    return c;
  });
  return withDangerousMod(config,['android',async c=>{
    const dir=path.join(c.modRequest.platformProjectRoot,'app/src/main/assets');
    fs.mkdirSync(dir,{recursive:true});
    fs.copyFileSync(model(c.modRequest.projectRoot),path.join(dir,name));
    return c;
  }]);
};
module.exports.digest=digest;
