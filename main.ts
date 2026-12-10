import {copyFileSync,existsSync,mkdirSync,readdirSync,statSync,readFileSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildRadar,parseSnapshot} from './lib/model.ts';
import {buildDossier} from './vendor/makefun-board.ts';
const here=fileURLToPath(new URL('.',import.meta.url));
function arg(k:string,d:string){const i=process.argv.indexOf('--'+k);if(i>=0&&process.argv[i+1])return process.argv[i+1];const e=process.argv.find(x=>x.startsWith('--'+k+'='));return e?e.slice(k.length+3):d}
const inp=arg('input','/input/snapshot.json'),file=inp.endsWith('.json')?inp:join(inp,'snapshot.json'),out=arg('output',process.env.MAKEFUN_OUTPUT_DIR||'/output');
if(!existsSync(file)){console.error(`token radar: snapshot not found: ${file}`);process.exit(2)}
const snap=parseSnapshot(readFileSync(file,'utf8')), {board,data}=buildRadar(snap);
const slugs=new Set(board.map(r=>r.slug));if(snap.watchlist.some(s=>!slugs.has(s)))throw Error('watchlist coverage failed');
for(let i=0;i<board.length;i++){const r=board[i];if(r.rank!==i+1||(i&&r.implied_value_usd>board[i-1].implied_value_usd)||r.farm_steps.length<3||r.farm_steps.length>12||r.farm_steps.some(s=>s.trim().length<20||s.trim().length>600||s.includes('${')))throw Error(`board validation failed at ${r.slug}`)}
mkdirSync(out,{recursive:true});writeFileSync(join(out,'board.json'),JSON.stringify({rows:board})+'\n');writeFileSync(join(out,'data.js'),`window.RADAR=${JSON.stringify(data)};\n`);
function cp(src:string,dst:string){mkdirSync(dst,{recursive:true});for(const n of readdirSync(src)){const p=join(src,n);if(statSync(p).isFile())copyFileSync(p,join(dst,n))}}
cp(join(here,'dashboard'),join(out,'dashboard'));cp(join(here,'screenshots'),join(out,'screenshots'));
writeFileSync(join(out,'dossier.json'),buildDossier(out,{text_max_bytes:65536,screenshots:{max:4,max_bytes:524288},dashboard:{max_files:400,max_bytes:4194304}}));
console.log(`token radar: ${snap.protocols.length} protocols, ${snap.watchlist.length} watchlist, ${board.length} board rows, ${data.stats.peers} peers`);
