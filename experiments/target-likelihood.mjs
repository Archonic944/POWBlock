// Rank public target tuples using answer frequencies, then verify candidates in that order.
// This experiment does not send beacons or change the challenge server.
// Usage: node experiments/target-likelihood.mjs [train=10000] [validation=3000] [test=5000] [output=/tmp/powblock-target-likelihood]
// Samples are cached by output prefix and split. Use a new prefix after changing the computation.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { DEFAULTS, MATRIX, candidateSpec, deriveParams, evaluateCandidate } from '../src/raster/puzzle.js';
import { nativeBatch, nativeBinary } from '../src/raster/native.js';

const P = 17, K = 41, PAIRS = [[0,1],[0,2],[0,3],[1,2],[1,3],[2,3]];
const key = a => a.reduce((n, v) => n * P + v, 0);
function random(seed) {
  let counter = 0, bytes = Buffer.alloc(0);
  return max => {
    if (bytes.length < 4) bytes = crypto.createHmac('sha256', seed).update(String(counter++)).digest();
    const value = bytes.readUInt32BE(); bytes = bytes.subarray(4); return value % max;
  };
}
const zeros = n => Array(n).fill(0);
function fit(rows) {
  const m = { n: rows.length, marginal: Array.from({length:4}, () => zeros(P)), pooled: zeros(P),
    pair: PAIRS.map(() => zeros(P*P)), differences: PAIRS.map(() => zeros(P)),
    joint: zeros(P**4), rotations: zeros(P**4), sum: zeros(P), equality: zeros(64) };
  for (const a of rows) {
    a.forEach((v,j) => { m.marginal[j][v]++; m.pooled[v]++; });
    let equality = 0;
    PAIRS.forEach(([i,j],k) => { m.pair[k][a[i]*P+a[j]]++; m.differences[k][(a[i]-a[j]+P)%P]++; if(a[i]===a[j]) equality |= 1<<k; });
    m.equality[equality]++; m.sum[a.reduce((x,y)=>x+y,0)%P]++; m.joint[key(a)]++;
    for(let j=0;j<4;j++) m.rotations[key([...a.slice(j),...a.slice(0,j)])]++;
  }
  // Exact uniform frequency for each equality pattern; many masks are impossible.
  m.equalityNull = zeros(64);
  for(let n=0;n<P**4;n++) { const a=decode(n); let mask=0; PAIRS.forEach(([i,j],k)=>{if(a[i]===a[j])mask|=1<<k;}); m.equalityNull[mask]++; }
  return m;
}
function decode(n) { const a=zeros(4); for(let j=3;j>=0;j--) {a[j]=n%P;n=Math.floor(n/P);} return a; }
function features(m,a) {
  const log = (count, total, cells, prior=1000) => Math.log((count+prior/cells)/(total+prior)*cells);
  const marginal = a.map((v,j)=>log(m.marginal[j][v],m.n,P));
  let pairs=0,diffs=0,mask=0;
  PAIRS.forEach(([i,j],k)=>{
    pairs += log(m.pair[k][a[i]*P+a[j]],m.n,P*P,5000)-marginal[i]-marginal[j];
    diffs += log(m.differences[k][(a[i]-a[j]+P)%P],m.n,P);
    if(a[i]===a[j])mask|=1<<k;
  });
  const eqNull=m.equalityNull[mask]/P**4;
  return {
    marginal:marginal.reduce((x,y)=>x+y,0), pooled:a.reduce((s,v)=>s+log(m.pooled[v],4*m.n,P),0),
    pairs,diffs,joint:log(m.joint[key(a)],m.n,P**4,100000),
    rotations:log(m.rotations[key(a)],4*m.n,P**4,100000),
    sum:log(m.sum[a.reduce((x,y)=>x+y,0)%P],m.n,P),
    equality:Math.log((m.equality[mask]+1000*eqNull)/(m.n+1000)/eqNull),
  };
}
const specifications = [
  ['uniform',{}], ['marginal',{marginal:1}], ['pooled marginal',{pooled:1}],
  ['pair differences',{diffs:1}], ['equalities',{equality:1}], ['sum',{sum:1}],
  ['joint',{joint:1}], ['joint with rotations',{rotations:1}],
  ...[0.1,0.3,1].map(w=>[`marginal + ${w} pair interactions`,{marginal:1,pairs:w}]),
  ...[0.1,0.3,1].map(w=>[`marginal + ${w} differences`,{marginal:1,diffs:w}]),
];
function table(m, weights) {
  return Float64Array.from({length:P**4},(_,n)=>{const f=features(m,decode(n));return Object.entries(weights).reduce((s,[k,w])=>s+w*f[k],0);});
}
function benchmark(rows, scores, seed) {
  const next=random(seed), rankSum=zeros(scores.length), rank2=zeros(scores.length), top=scores.map(()=>zeros(4));
  const limits=[1,5,10,20];
  for(const a of rows) {
    const decoys=Array.from({length:K-1},()=>key(Array.from({length:4},()=>next(P)))), winner=key(a);
    scores.forEach((s,k)=>{
      let better=0,ties=0;for(const d of decoys){if(s[d]>s[winner])better++;else if(s[d]===s[winner])ties++;}
      const rank=1+better+ties/2; rankSum[k]+=rank;rank2[k]+=rank*rank;
      limits.forEach((limit,j)=>top[k][j]+=Math.max(0,Math.min(1,(limit-better)/(ties+1))));
    });
  }
  return scores.map((_,k)=>{
    const mean=rankSum[k]/rows.length,se=Math.sqrt(Math.max(0,rank2[k]/rows.length-mean*mean)/rows.length);
    return {samples:rows.length,meanEvaluations:mean,mean95Interval:[mean-1.96*se,mean+1.96*se],savedVersusRandomOrder:1-mean/21,
      savedVersusAllCandidates:1-mean/41,top1:top[k][0]/rows.length,top5:top[k][1]/rows.length,top10:top[k][2]/rows.length,top20:top[k][3]/rows.length};
  });
}

export function rankTargets(offsets, model) {
  return offsets.map((target,i)=>({candidate:i+1,score:model.scores[key(target)]})).sort((a,b)=>b.score-a.score||a.candidate-b.candidate);
}
// Returns the first verified match. A decoy can match by chance; a network client
// would continue if claiming that match did not complete the challenge.
export function solveByLikelihood(p,model) {
  if(p.period!==P)throw Error('this model requires period 17');
  const order=rankTargets(p.offsets.slice(1),model);let evaluations=0;
  for(const {candidate} of order) {
    const heights=evaluateCandidate(p,p.cands[candidate-1]).heights;evaluations++;
    if(heights.every((h,j)=>h%p.period===p.offsets[candidate][j]))return {candidate,evaluations};
  }
  return {candidate:null,evaluations};
}

async function main() {
  const [train=10000,validation=3000,test=5000]=process.argv.slice(2,5).map(Number),out=process.argv[5]??'/tmp/powblock-target-likelihood';
  if(![train,validation,test].every(n=>Number.isSafeInteger(n)&&n>0))throw Error('sample counts must be positive integers');
  if(!nativeBinary())throw Error('a native compiler is required');
  const p={...DEFAULTS,matrix:MATRIX},samples={};let elapsed=performance.now();
  const fingerprint=crypto.createHash('sha256');
  for(const file of ['puzzle.js','model.js','native.js','eval.c'])fingerprint.update(fs.readFileSync(new URL(`../src/raster/${file}`,import.meta.url)));
  const implementation=fingerprint.digest('hex');
  for(const [split,count] of Object.entries({train,validation,test})) {
    const file=`${out}-${split}-${count}.json`;
    if(fs.existsSync(file)){samples[split]=JSON.parse(fs.readFileSync(file));console.log(`loaded ${split}: ${samples[split].length}`);continue;}
    const next=random(`target-likelihood-v1:${split}`),rows=[];
    for(let done=0;done<count;done+=128){
      const candidates=Array.from({length:Math.min(128,count-done)},()=>candidateSpec(p,next));
      rows.push(...nativeBatch(p,candidates).map(h=>h.map(v=>v%P)));
      if(done%1024===0||rows.length===count)console.log(`${split}: ${rows.length}/${count}; elapsed ${((performance.now()-elapsed)/1000).toFixed(1)}s`);
    }
    fs.writeFileSync(file,JSON.stringify(rows));samples[split]=rows;
  }
  const fitted=fit(samples.train),scores=specifications.map(([,weights])=>table(fitted,weights));
  const validationResults=benchmark(samples.validation,scores,'target-likelihood-v1:validation-decoys');
  const selected=validationResults.reduce((best,r,i)=>r.meanEvaluations<validationResults[best].meanEvaluations?i:best,0);
  const testResults=benchmark(samples.test,[scores[0],scores[selected]],'target-likelihood-v1:test-decoys');
  const model={name:specifications[selected][0],period:P,implementation,weights:specifications[selected][1],scores:Array.from(scores[selected])};
  fs.writeFileSync(`${out}-model.json`,JSON.stringify(model));
  const report={configuration:{train,validation,test,workingSide:1024,candidates:K,implementation},
    validation:validationResults.map((r,i)=>({name:specifications[i][0],...r})),selected:model.name,
    test:{uniform:testResults[0],selected:testResults[1]},demo:[]};
  // End-to-end local check: the solver only reads public candidate recipes and targets.
  for(let i=0;i<10;i++) {
    const challenge=deriveParams('target-likelihood-demo',String(i)),before=performance.now();
    const {size,frame,period,matrix,cands,offsets}=challenge;
    const solved=solveByLikelihood({size,frame,period,matrix,cands,offsets},model);
    report.demo.push({...solved,planted:challenge.planted.includes(solved.candidate),milliseconds:performance.now()-before});
  }
  fs.writeFileSync(`${out}-report.json`,JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));console.log(`Saved model and report under ${out}`);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();
