// Two-process lock race test (formalized 2027-01-02 from the approved
// same-machine simulation). Two independent OS processes race for the same
// authorization and for the same pending outbox message. Exactly one may
// execute/send per round; the loser must be rejected, never double-send.
// Boundary: same machine, shared disk. This does NOT close the
// cross-machine lock residual. Status remains SECURITY UNPROVEN.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs'), os = require('node:os'),
  path = require('node:path'), cp = require('node:child_process');

const SRC = path.join(__dirname, '..', 'src');
const CHILD = `
const fs=require('node:fs'),path=require('node:path');
const [mode,dir,go]=process.argv.slice(1);
const X=require(${JSON.stringify(path.join(SRC, 'extensions.js'))});
const O=require(${JSON.stringify(path.join(SRC, 'outbox.js'))});
while(!fs.existsSync(go)){}
let out;
(async()=>{ try{
 if(mode==='ledger'){
   const ledger=new X.ConsumptionLedger(path.join(dir,'consume.log'));
   const auth={authorizationId:'auth-race-1',subjectId:'s-1',governanceDomain:'d-1',purpose:'EXECUTION',governanceEpoch:1,validFrom:1,validUntil:99,authorityScope:['EXECUTE'],revocationStatus:'ACTIVE'};
   const ctx={subjectId:'s-1',actionId:'act-1',scope:['EXECUTE'],purpose:'EXECUTION',domain:'d-1',epoch:1,seq:5,revocationKnown:true,dependenciesValid:true,consumed:false,basisClaimDigest:'a'.repeat(64)};
   const r=X.commitProtectedAction({auth,ctx,ledger,execute:()=>{fs.appendFileSync(path.join(dir,'sends.log'),process.pid+'\\n');return 'done';}});
   out={ok:r.ok,code:r.code||null};
 } else {
   const r=await O.consumeOutbox(path.join(dir,'outbox.ndjson'),()=>{fs.appendFileSync(path.join(dir,'sends.log'),process.pid+'\\n');return{sent:true,confirmed:true,upstreamId:'m-1'};},'test-key');
   out={results:r};
 }
}catch(e){out={error:e.code||e.message};}
console.log(JSON.stringify(out)); })();
`;

function race(mode, setup) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-race-'));
  setup(dir);
  const go = path.join(dir, 'go');
  const kids = [0, 1].map(() =>
    cp.spawn('node', ['-e', CHILD, mode, dir, go], { encoding: 'utf8' }));
  const outs = kids.map(k => new Promise(res => {
    let s = ''; k.stdout.on('data', d => s += d);
    k.on('close', () => res(s.trim()));
  }));
  setTimeout(() => fs.writeFileSync(go, '1'), 150);
  return Promise.all(outs).then(lines => {
    const sendsFile = path.join(dir, 'sends.log');
    const sends = fs.existsSync(sendsFile)
      ? fs.readFileSync(sendsFile, 'utf8').trim().split('\n').filter(Boolean).length
      : 0;
    return { lines: lines.map(l => JSON.parse(l)), sends };
  });
}

const ROUNDS = 25;

test('two processes racing one authorization: exactly one execution', async () => {
  for (let i = 0; i < ROUNDS; i++) {
    const r = await race('ledger', () => {});
    assert.strictEqual(r.lines.filter(x => x.ok).length, 1,
      `round ${i}: expected exactly one success`);
    assert.strictEqual(r.sends, 1, `round ${i}: double-send or zero-send`);
  }
});

test('two processes racing one outbox message: exactly one send', async () => {
  for (let i = 0; i < ROUNDS; i++) {
    const r = await race('outbox', dir => fs.writeFileSync(
      path.join(dir, 'outbox.ndjson'),
      JSON.stringify({ upstreamId: 'm-1', state: 'QUEUED', to: 'x',
        bodyDigest: 'b', epoch: 1, authorizationId: 'auth-race-1' }) + '\n'));
    assert.strictEqual(r.sends, 1, `round ${i}: double-send or zero-send`);
  }
});

test('residual lock blocks sending as UNKNOWN, never bypasses', async () => {
  const O = require(path.join(SRC, 'outbox.js'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wal-stale-'));
  const f = path.join(dir, 'outbox.ndjson');
  fs.writeFileSync(f, JSON.stringify({ upstreamId: 'm-1', state: 'QUEUED' }) + '\n');
  fs.writeFileSync(f + '.lock', 'stale');
  let sent = 0;
  const r = await O.consumeOutbox(f, () => { sent++; return { sent: true }; }, 'k');
  assert.strictEqual(sent, 0);
  assert.ok(JSON.stringify(r).includes('UNKNOWN'));
});
