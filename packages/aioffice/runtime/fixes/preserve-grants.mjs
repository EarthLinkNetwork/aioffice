// Apply to the build stage only. Keep upstream SQL and journal identities intact.
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const upstream='84028929418fca99256357576e4fdd200972d34c63c3e84984b42218bc9fc1f9';
const patched='73813e53a1c98115e2c0858bbc36baced81fcb27883a75af537fa03b9bf6eed7';
const defaults={
  '0359_commentary_view_human_defaults.sql':'8e969bf2cd7c42471e86f0df505d8afe5e700a4029810379eafc50d0f8c05819',
  '0423_agent_config_read_defaults.sql':'dfb2f7e1a961058708b62ec59575119f216242c9f1e70075d538f08d865d8949',
};
const hash=data=>createHash('sha256').update(data).digest('hex');

function transform(source,expected=upstream) {
  if(hash(source)!==expected) throw Error('Unexpected migration executor');
  const anchor='for (const statement of splitMigrationStatements(migrationContent)) {';
  if(source.split(anchor).length!==2) throw Error('Unexpected migration loop');
  return source.replace(anchor,`// AI Office: these two data-only migrations grant new access.
                    // Consume them without writes, retaining the original journal hash.
                    const grantDefaults = ${JSON.stringify(defaults)};
                    const preserve = Object.hasOwn(grantDefaults, migrationFile);
                    if (preserve && grantDefaults[migrationFile] !== hash)
                        throw new Error("Unexpected permission migration content");
                    for (const statement of preserve ? [] : splitMigrationStatements(migrationContent)) {`);
}

// The four GET handlers used the company grant before 2026.1221.0.
// The target-specific gate additionally permits self access without any grant.
// Keep the latter for operations that already used it, including mutations.
export function transformRoutes(source) {
  if(hash(source)!=='f438dd7faea5031d18010e7cb1ccf7959cf5813e76f935a4ff1e1e5e35e880a0')
    throw Error('Unexpected agent routes');
  const anchor='await assertCanReadAgent(req, agent);';
  if(source.split(anchor).length!==5) throw Error('Unexpected agent read checks');
  // A scoped grant must not unredact a peer's detail. Keep the self branch.
  const detail='actorCanReadConfigurationsForCompany(req, agent.companyId, agent.id)';
  if(source.split(detail).length!==2) throw Error('Unexpected agent detail check');
  return source.replace(detail,'actorCanReadConfigurationsForCompany(req, agent.companyId)').replaceAll(anchor,
    'await assertCanReadConfigurations(req, agent.companyId);');
}

// Only the startup sweep must not re-seed existing memberships. Explicit
// creation, invitations, role changes and owner bootstrap keep their defaults.
function preserveMembers(source) {
  if(hash(source)!=='29bd85a129859e8ffd4f4a47240e92101a21a3ff0e4b541888a199a15306fbab')
    throw Error('Unexpected membership compatibility service');
  const start=source.indexOf('    const activeHumanMemberships =');
  const end=source.indexOf('    return {',start);
  if(start<0||end<start) throw Error('Unexpected startup grant sweep');
  return source.slice(0,start)+'    const humanGrantsInserted = 0; // Preserve existing grants on startup.\n'+source.slice(end);
}

export function check(root,apply=false) {
  const dir=join(root,'@paperclipai/db');
  const pkg=JSON.parse(readFileSync(join(dir,'package.json'),'utf8'));
  if(pkg.name!=='@paperclipai/db'||pkg.version!=='2026.1221.0') throw Error('Unexpected DB package');
  for(const [file,digest] of Object.entries(defaults)){
    if(hash(readFileSync(join(dir,'dist/migrations',file)))!==digest) throw Error('Unexpected permission migration');
  }
  const file=join(dir,'dist/client.js');
  const source=readFileSync(file,'utf8');
  const result=apply?transform(source):source;
  if(hash(result)!==patched) throw Error('Unexpected patched migration executor');
  const server=join(root,'@paperclipai/server');
  const meta=JSON.parse(readFileSync(join(server,'package.json'),'utf8'));
  if(meta.name!=='@paperclipai/server'||meta.version!==pkg.version) throw Error('Unexpected server');
  const routes=join(server,'dist/routes/agents.js');
  const original=readFileSync(routes,'utf8');
  const restored=apply?transformRoutes(original):original;
  if(hash(restored)!=='e2fb79498fe0beae723603f0fa1757ea8792b97ce65265809ee78af320983192') throw Error('Unexpected patched agent routes');
  const cliDir=join(root,'paperclipai');
  const cliMeta=JSON.parse(readFileSync(join(cliDir,'package.json'),'utf8'));
  if(cliMeta.name!=='paperclipai'||cliMeta.version!==pkg.version) throw Error('Unexpected CLI');
  const cli=join(cliDir,'dist/index.js');
  const bundle=readFileSync(cli,'utf8');
  const updated=apply?transform(bundle,'778f562e0544b067c22daf2b931ac4181c0b6fc8bdaabc64438755dfce1d9539'):bundle;
  if(hash(updated)!=='ed91e11686fa035f1b2b887bb36dcbf4d4a8ff1212371a6dfb2417c5c6c60fc2') throw Error('Unexpected patched CLI');
  const service=join(server,'dist/services/principal-access-compatibility.js');
  const compatibility=readFileSync(service,'utf8');
  const preserved=apply?preserveMembers(compatibility):compatibility;
  if(hash(preserved)!=='82b844d4eddc74df81e8423cc82d9bbc57bcf0e46c0bf6e1f733bcbb00a4b2e0') throw Error('Unexpected patched membership service');
  if(apply) {
    writeFileSync(cli,updated);
    writeFileSync(service,preserved);
    writeFileSync(file,result);
    writeFileSync(routes,restored);
  }
  return patched;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  console.log(check(process.argv[2],process.argv[3]==='--apply'));
