/* Deterministic correctness tests; synthetic fixtures are NOT market results. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, targetForDecision, type Candle, type Decision } from "./racer.js";
import { sizeAndStops } from "./risk.js";
import { marketFeatures } from "./regime.js";

const make = (step = 0.4): Candle[] => Array.from({length:70},(_, i) => {
  const o = 100+i*step, c=o+step;
  return {t:i*14_400_000,o,c,h:Math.max(o,c)+0.2,l:Math.min(o,c)-0.2,v:100};
});
const snap = {asset:"BTC",interval:"4h",candles:make()};
const neutral: Decision = {action:"flat",size:0,stop:null,take:null,reason:"test"};
test("invalid interval and invalid OHLC do not generate an exit or order", async () => {
  assert.equal(targetForDecision(await decide({...snap,interval:"5m"}),0.2),null);
  const bad = make(); bad[3].h = 0;
  assert.equal(targetForDecision(await decide({...snap,candles:bad}),0.2),null);
});
test("missing history and unordered candles hold existing targets",async()=>{
  assert.equal(targetForDecision(await decide({...snap,candles:make().slice(0,20)}),0.2),null);
  const bad=make(); bad[4].t=bad[3].t;
  assert.equal(targetForDecision(await decide({...snap,candles:bad}),-0.2),null);
});
test("explicit exit, ordinary hold and adverse-side exit are distinct",()=>{
  assert.equal(targetForDecision(neutral,0.2),null);
  assert.equal(targetForDecision({...neutral,exit:true},-0.2),0);
  assert.equal(targetForDecision({...neutral,exitSide:"long"},0.2),0);
  assert.equal(targetForDecision({...neutral,exitSide:"long"},-0.2),null);
  assert.equal(targetForDecision({...neutral,exitSide:"short"},-0.2),0);
});
test("positive and negative directional path is measured correctly",()=>{
  assert.equal(marketFeatures(snap)?.efficiency,1);
  assert.ok(marketFeatures(snap)!.impulse>0);
  assert.ok(marketFeatures({...snap,candles:make(-0.4)})!.impulse<0);
});
test("strong adverse path creates a side-specific exit on BTC, not SOL",async()=>{
  const d=await decide(snap);
  assert.equal(d.action,"flat"); // RSI 100 blocks the stretched trend.
  assert.equal(d.exitSide,"short");
  assert.equal(targetForDecision(d,-0.2),0);
  assert.equal(targetForDecision(d,0.2),null);
  const sol=await decide({...snap,asset:"SOL"});
  assert.equal(targetForDecision(sol,-0.2),null);
});
test("confirmed sizing remains bounded, flat sizing is zero, and stop/take direction is correct",()=>{
  for(const bias of ["long","short"] as const) for(const regime of ["trending","ranging","volatile"] as const) {
    for(const strength of [0,0.5,0.9,1]) {
      const sized=sizeAndStops(snap,{bias,strength,reason:"test"},regime);
      assert.ok(sized.size>0&&sized.size<=1);
      const p=snap.candles.at(-1)!.c;
      assert.ok(bias==="long"?sized.stop<p&&sized.take>p:sized.stop>p&&sized.take<p);
    }
  }
  assert.equal(sizeAndStops(snap,{bias:"flat",strength:0,reason:"test"},"trending").size,0);
  assert.equal(targetForDecision({...neutral,action:"short",size:2}),-1);
});

test("neutral holds valid small and normal targets; explicit exits still close", async()=>{
  const d=await decide({...snap,asset:"SOL"});
  assert.equal(d.action,"flat");
  assert.equal(targetForDecision(d,0.04),null);
  assert.equal(targetForDecision(d,-0.05),null);
  assert.equal(targetForDecision(d,0.10),null);
  assert.equal(targetForDecision(d,0),null);
  assert.equal(targetForDecision(await decide({...snap,interval:"5m"}),0.04),null);
});
test("secondary confirmation can reverse or enter; never resize same-side established exposure",()=>{
  const d:Decision={...neutral,action:"long",size:0.2,entryOnly:true};
  assert.equal(targetForDecision(d,0),0.2);
  assert.equal(targetForDecision(d,0.05),null);
  assert.equal(targetForDecision(d,-0.04),0.2);
  assert.equal(targetForDecision(d,0.20),null);
  assert.equal(targetForDecision({...d,exitSide:"short"},-0.20),0.20);
});


test("confirmed volatile signal can produce a sub-0.10x target",()=>{
  const wide={...snap,candles:make().map(c=>({...c,h:Math.max(c.o,c.c)*1.012,l:Math.min(c.o,c.c)*0.988}))};
  const r=sizeAndStops(wide,{bias:"long",strength:0.56,reason:"test"},"volatile");
  assert.ok(r.size>=0.01&&r.size<0.1);
  assert.equal(targetForDecision({...neutral,action:"long",size:r.size}),r.size);
  assert.equal(targetForDecision({...neutral,exit:true},r.size),0);
  assert.equal(targetForDecision({...neutral,exitSide:"long"},r.size),0);
});
