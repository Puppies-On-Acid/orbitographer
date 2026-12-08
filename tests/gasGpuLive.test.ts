import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { legacyGasSpec } from '../src/domain/gasAppearance.ts';
import type { GasRecipe } from '../src/domain/gasAppearance.ts';
import { bindGasMap, createGasTexture } from '../src/rendering/gasMaterial.ts';
import { gasGpuFailureReason, liveGasBudget, registerGasGpuView } from '../src/rendering/gasGpuLive.ts';
import type { GasGpuView } from '../src/rendering/gasGpuLive.ts';
import type { GasGpuMap } from '../src/rendering/gasGpuPrototype.ts';

test('production GPU gas capacity fails closed; DEV overrides and CPU research stay explicit', () => {
  const GiB=2**30, MiB=2**20;
  const unknown={ram:null,dedicated:null}, mid={ram:16*GiB,dedicated:8*GiB}, high={ram:32*GiB,dedicated:24*GiB};
  assert.equal(liveGasBudget(false,'gpu',false,unknown),0);
  assert.equal(liveGasBudget(false,undefined,false,{ram:16*GiB,dedicated:6*GiB}),0);
  assert.equal(liveGasBudget(false,undefined,false,{ram:8*GiB,dedicated:24*GiB}),0);
  assert.equal(liveGasBudget(false,undefined,false,mid),64*MiB);
  assert.equal(liveGasBudget(false,'cpu',false,high),128*MiB);
  assert.equal(liveGasBudget(true,'cpu',false,high),0);
  assert.equal(liveGasBudget(true,'gpu',true,unknown),64*MiB);
  assert.equal(liveGasBudget(true,undefined,true,high),0);
});

const recipe = (seed:number) => ({study:'rose',bake:{...legacyGasSpec('rose',0),noiseSeed:seed}} as GasRecipe);
const tick=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
function map(width:number,height:number) {
  const target=new THREE.WebGLRenderTarget(width,height);
  let disposals=0;
  const result:GasGpuMap={target,texture:target.texture,bytes:width*height*4,milliseconds:1,prepareMs:0,stripes:1,maxSubmitMs:.1,
    dispose:()=>{disposals++;target.dispose();}};
  return {result,disposals:()=>disposals};
}
function fakeView(request:GasGpuView['request']):GasGpuView {
  const c=new AbortController();
  return {renderer:{} as THREE.WebGLRenderer,signal:c.signal,eligible:()=>true,request,
    frame:()=>{},takeFrame:()=>true,allowPreparation:()=>{},preparationAllowed:()=>true,stop:()=>c.abort()};
}
test('live gas map lease replaces placeholder on both materials, then preview, and releases exactly once',async()=>{
  const a=map(512,256), b=map(2048,1024);
  let deliver!: (map:GasGpuMap)=>void, calls=0,ready=0;
  const view=fakeView(async(_spec,w)=>{
    calls++;
    if(w===512)return a.result;
    return new Promise<GasGpuMap>(resolve=>{deliver=resolve;});
  });
  const handle=createGasTexture(recipe(8001),()=>ready++,8,undefined,undefined,view);
  const m1=new THREE.MeshStandardMaterial(),m2=new THREE.MeshBasicMaterial();
  try {
    bindGasMap(handle,m1);bindGasMap(handle,m2);
    assert.equal(m1.map,handle);assert.equal(m2.map,handle);
    await tick();
    assert.equal(m1.map,a.result.texture);assert.equal(m2.map,a.result.texture);
    assert.equal(handle.userData.gasState,'generating');assert.equal(handle.userData.gasPreview,true);
    assert.equal(a.disposals(),0);
    deliver(b.result);await tick();
    assert.equal(m1.map,b.result.texture);assert.equal(m2.map,b.result.texture);
    assert.equal(handle.userData.gasState,'ready');assert.equal(handle.userData.gasBackend,'gpu');
    assert.equal(a.disposals(),1);assert.equal(ready,2);assert.equal(calls,2);
    handle.dispose();assert.equal(b.disposals(),1);
    handle.dispose();assert.equal(b.disposals(),1);
  } finally {m1.dispose();m2.dispose();handle.dispose();}
});
test('late GPU result cannot publish after view retirement',async()=>{
  const a=map(512,256);
  let deliver!: (map:GasGpuMap)=>void,ready=0;
  const view=fakeView(()=>new Promise(resolve=>{deliver=resolve;}));
  const handle=createGasTexture(recipe(8002),()=>ready++,4,undefined,undefined,view);
  const mat=new THREE.MeshStandardMaterial();
  try {
    bindGasMap(handle,mat);await tick();
    view.stop();deliver(a.result);await tick();
    assert.equal(mat.map,handle);assert.equal(ready,0);assert.equal(a.disposals(),1);
  }finally{handle.dispose();mat.dispose();}
});
test('late GPU result cannot publish after the texture owner is disposed',async()=>{
  const a=map(512,256);
  let deliver!: (map:GasGpuMap)=>void,ready=0;
  const view=fakeView(()=>new Promise(resolve=>{deliver=resolve;}));
  const handle=createGasTexture(recipe(8003),()=>ready++,4,undefined,undefined,view);
  const mat=new THREE.MeshStandardMaterial();
  try{
    bindGasMap(handle,mat);await tick();handle.dispose();deliver(a.result);await tick();
    assert.equal(mat.map,handle);assert.equal(ready,0);assert.equal(a.disposals(),1);
  }finally{handle.dispose();mat.dispose();}
});

test('GPU full-map failure preserves the preview until CPU fallback replaces it',async()=>{
  const original=globalThis.Worker;
  class FakeWorker {
    static instance:FakeWorker;
    onmessage!: (event:{data:{pixels:Uint8Array;milliseconds:number}})=>void;
    onerror!:()=>void;
    constructor(){FakeWorker.instance=this;}
    postMessage(){}
    terminate(){}
  }
  globalThis.Worker=FakeWorker as unknown as typeof Worker;
  const a=map(512,256);
  const view=fakeView(async(_spec,w)=>{if(w===512)return a.result;throw new Error('budget');});
  let ready=0;
  const handle=createGasTexture(recipe(8004),()=>ready++,4,undefined,undefined,view);
  const mat=new THREE.MeshStandardMaterial();
  try {
    bindGasMap(handle,mat);
    await tick();await tick();
    assert.equal(mat.map,a.result.texture);
    assert.equal(a.disposals(),0);
    FakeWorker.instance.onmessage({data:{pixels:new Uint8Array(2048*1024*4),milliseconds:1}});
    await tick();await tick();
    assert.equal(mat.map,handle);
    assert.equal(handle.userData.gasBackend,'cpu');
    assert.equal(handle.userData.gasState,'ready');
    assert.equal(handle.image.width,2048);
    assert.equal(a.disposals(),1);
    assert.equal(ready,2);
  } finally {handle.dispose();mat.dispose();globalThis.Worker=original;}
});

test('GPU fallback diagnostics preserve first error type and bounded message', () => {
  assert.equal(gasGpuFailureReason(new Error('GPU gas stripe 0 draw/fence: GPU fence failed')), 'Error: GPU gas stripe 0 draw/fence: GPU fence failed');
  assert.equal(gasGpuFailureReason('x'.repeat(1000)).length, 240);
});

test('Issue #102: a view allows the bake program preparation only after its scene preparation was submitted or it drew', () => {
  const renderer = { getContext: () => ({ isContextLost: () => false }) } as unknown as THREE.WebGLRenderer;
  const view = registerGasGpuView(renderer);
  assert.equal(view.preparationAllowed(), false, 'not before the scene submitted its own programs');
  view.allowPreparation();
  assert.equal(view.preparationAllowed(), true);
  const next = registerGasGpuView(renderer);
  assert.equal(view.preparationAllowed(), false, 'a replaced view never allows preparation');
  assert.equal(next.preparationAllowed(), false, 'each scene view starts closed');
  next.frame(true);
  assert.equal(next.preparationAllowed(), true, 'a granted frame permit also allows it (no path waits longer than before)');
  next.stop();
  assert.equal(next.preparationAllowed(), false);
});
