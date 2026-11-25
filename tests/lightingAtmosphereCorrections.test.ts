import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { blackbodyVisibleResponse, computeSystemIllumination, SOLAR_REFERENCE } from '../src/domain/stellarRadiometry.ts';
import { displayKey, displayLightSet, LIGHTING_DISPLAY, MAX_VISIBLE_DISPLAY_GAIN, systemLightingExposure } from '../src/rendering/lightingDisplay.ts';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import { terrestrialRecipe } from '../src/domain/terrestrialRecipe.ts';
import { aerial, skylight, sunTransmittance, traceRay } from '../src/domain/atmosphereScattering.ts';
import type { StarLight, Vec3 } from '../src/domain/atmosphereScattering.ts';
import type { BodyRecord, RawScan, Vector3 } from '../src/domain/types.ts';

const AU=SOLAR_REFERENCE.astronomicalUnitM, epoch=Date.parse('2026-11-18T00:00:00Z');
const star=(id:number,t:number,r:number):BodyRecord=>({id,name:'Synthetic source '+id,kind:'Star',scan:{StarType:t===632?'Y':'G',SurfaceTemperature:t,Radius:r}});
const planet:BodyRecord={id:10,name:'Synthetic target',kind:'Planet',scan:{PlanetClass:'High metal content body',Radius:6e6}};
const tree=(stars:BodyRecord[])=>buildHierarchy({address:'18446744073709551615',name:'SYNTHETIC regression',bodies:[...stars,planet]});
const position=(entries:[number,Vector3][])=>new Map(entries);
const near=(a:number,b:number,tol=1e-10)=>assert.ok(Math.abs(a-b)<=tol*Math.max(1e-300,Math.abs(b)),`${a} vs ${b}`);
const scan=(gas='Nitrogen',atm=1,extra:RawScan={}):RawScan=>({PlanetClass:'High metal content body',AtmosphereType:gas,
  Atmosphere:gas+' atmosphere',AtmosphereComposition:[{Name:gas,Percent:100}],SurfacePressure:atm*101325,
  SurfaceTemperature:300,SurfaceGravity:10,Radius:6e6,...extra});
const optics=(s:RawScan)=>assessAtmosphere(s)!.optics!;
const sunlight:StarLight={towardStar:[0,0,1],irradiance:[5,5,5]};

test('Y-only illumination retains its extremely weak absolute optical energy at every allowed distance',()=>{
  const y=star(1,632,.09*SOLAR_REFERENCE.radiusM),t=tree([y]);
  for(const distance of [1.1*(y.scan.Radius as number),.01*AU,AU,100*AU]){
    const r=computeSystemIllumination(t,epoch,10,position([[1,{x:distance,y:0,z:0}],[10,{x:0,y:0,z:0}]]));
    const display=displayLightSet(r,{referenceVisibleWm2:r.totalVisibleXyzWm2[1],sampledBodies:1,samples:1});
    assert.equal(r.status,'known');assert.ok(r.totalBolometricWm2>0);
    assert.ok(display.lights.every(l=>l.color.every(c=>c>=0&&c<1e-8)),'never daylight from a normalised IR tail');
    assert.ok(display.gain<=MAX_VISIBLE_DISPLAY_GAIN*(1+1e-12));assert.equal(display.floor,0);
  }
  assert.equal(LIGHTING_DISPLAY.floorIrradiance,0,'no ambient shortcut');
  assert.equal(systemLightingExposure(tree([])).referenceVisibleWm2,null,'no solar data fallback');
});

test('mixed stars preserve independent directions and absolute visible ratios, including a tiny Y contribution',()=>{
  const y=star(1,632,.09*SOLAR_REFERENCE.radiusM),g=star(2,5772,SOLAR_REFERENCE.radiusM);
  const t=tree([y,g]),p=position([[1,{x:AU,y:0,z:0}],[2,{x:-AU,y:0,z:0}],[10,{x:0,y:0,z:0}]]);
  const r=computeSystemIllumination(t,epoch,10,p),e={referenceVisibleWm2:r.totalVisibleXyzWm2[1],sampledBodies:1,samples:1};
  const out=displayLightSet(r,e);assert.equal(out.lights.length,2);
  assert.ok(out.lights[0].direction.x>0&&out.lights[1].direction.x<0);
  const yOnly=computeSystemIllumination(tree([y]),epoch,10,p),gOnly=computeSystemIllumination(tree([g]),epoch,10,p);
  for(let c=0;c<3;c++)near(r.totalVisibleLinearRgbWm2[c],yOnly.totalVisibleLinearRgbWm2[c]+gOnly.totalVisibleLinearRgbWm2[c]);
  assert.ok(Math.max(...out.lights[0].color)<1e-12*Math.max(...out.lights[1].color));
  assert.deepEqual(computeSystemIllumination(t,epoch,10,p),r,'same data/UTC is exact');
});

test('out-of-gamut projection preserves CIE luminance; exposure cannot amplify a vanishing visible tail',()=>{
  for(const temperature of [300,632,1273,1974,5772,40000,8e6]){
    const response=blackbodyVisibleResponse(temperature);
    assert.ok(response.linearRgbPerWatt.every(c=>Number.isFinite(c)&&c>=0));
    const rgbY=response.linearRgbPerWatt.reduce((s,v,c)=>s+v*[.2126729,.7151522,.0721750][c],0);
    near(rgbY,response.xyzPerWatt[1],2e-6);
  }
  for(const y of [1e-250,1e-20,1e-10,.01,1,1e3])for(const reference of [1e-200,1e-12,1,1e8])
    assert.ok(displayKey(y,reference)<=y*MAX_VISIBLE_DISPLAY_GAIN*(1+1e-12));
  for(const invalid of [NaN,Infinity,-1,0])assert.equal(displayKey(invalid,1),0);
});

test('all eight terrestrial classes use gas optics without automatic white/cloud aerosol decks',()=>{
  for(const klass of ['Earthlike body','Water world','Ammonia world','Rocky body','Rocky ice body','Icy body','High metal content body','Metal rich body']){
    const a=assessAtmosphere(scan('CarbonDioxide',5,{PlanetClass:klass,SurfaceTemperature:600,Atmosphere:'Hot thick carbon dioxide atmosphere'}))!;
    assert.ok(a.optics);assert.ok(Math.max(...a.optics!.hazeTau)<.07);
    const transmitted=sunTransmittance(a.optics!,[0,0,1],[0,0,1]);
    assert.ok(transmitted[0]>.65&&transmitted[1]>.4,'moderate CO2 gas retains red/green surface light');
    assert.ok(transmitted[2]<transmitted[0],'wavelength dependent gas extinction');
    assert.ok(a.notes.illustrative.some(n=>/aerosols are NOT recorded/.test(n)));
  }
});

test('gas column optical depth is continuous from thin to truly opaque, composition-dependent and gravity-aware',()=>{
  let previous=[1,1,1];
  for(const pressure of [.001,.1,1,5,20,100,10000]){
    const o=optics(scan('Nitrogen',pressure)),t=sunTransmittance(o,[0,0,1],[0,0,1]);
    t.forEach((v,c)=>assert.ok(v>=0&&v<=previous[c]));previous=t;
    const path=aerial(o,[0,0,1],[0,0,1],5,[sunlight]);
    assert.ok([...path.inscatter,...path.transmittance].every(v=>Number.isFinite(v)&&v>=0));
  }
  assert.ok(previous.every(t=>t<1e-10),'genuinely thick gas may hide the surface');
  const gases=['Nitrogen','CarbonDioxide','Methane','Water','SulphurDioxide','Helium'];
  const signatures=gases.map(g=>JSON.stringify(optics(scan(g,5)).rayleighTau));assert.equal(new Set(signatures).size,gases.length);
  const ch4=optics(scan('Methane',1)),water=optics(scan('Water',1));
  assert.ok(ch4.absorptionTau[0]>ch4.absorptionTau[1]&&water.absorptionTau[0]>water.absorptionTau[1]);
  assert.deepEqual(optics(scan('CarbonDioxide',1)).absorptionTau,[0,0,0],'IR opacity is not white visible extinction');
  const a=assessAtmosphere(scan())!,lowG=assessAtmosphere(scan('Nitrogen',1,{SurfaceGravity:5}))!,hot=assessAtmosphere(scan('Nitrogen',1,{SurfaceTemperature:600}))!;
  near(lowG.optics!.rayleighTau[1],2*a.optics!.rayleighTau[1]);near(hot.facts.scaleHeightM!,2*a.facts.scaleHeightM!);
});

test('atmospheric limbs and multi-star scattering use each independent spectrum without creating light',()=>{
  const o=optics(scan('Nitrogen',5));
  const red:StarLight={towardStar:[0,0,1],irradiance:[2,.15,.01]},blue:StarLight={towardStar:[1,0,0],irradiance:[.1,.3,1.2]};
  const a=aerial(o,[0,0,1],[0,0,1],5,[red]),b=aerial(o,[0,0,1],[0,0,1],5,[blue]),both=aerial(o,[0,0,1],[0,0,1],5,[red,blue]);
  for(let c=0;c<3;c++)near(both.inscatter[c],a.inscatter[c]+b.inscatter[c]);
  const night=aerial(o,[0,0,1],[0,0,1],5,[]);assert.deepEqual(night.inscatter,[0,0,0]);
  const limb=traceRay(o,[1+.014,0,40],[0,0,-1],[blue]);assert.equal(limb.hitSurface,false);
  assert.ok(limb.inscatter[2]>0&&limb.transmittance[2]<limb.transmittance[0]);
  const dense=optics(scan('CarbonDioxide',100));
  for(const theta of [0,.6,1.2,1.45]){
    const point:Vec3=[Math.sin(theta),0,Math.cos(theta)];
    const result=aerial(dense,point,[0,0,1],5,[sunlight]);
    result.inscatter.forEach(v=>assert.ok(v>=0&&v*Math.PI/5<=1,'preserve the established passive-atmosphere energy bound'));
  }
  const sky=skylight(o,[0,0,1],[0,0,1]);assert.ok(sky.every(v=>v>=0&&v<=1));
});

test('missing, malformed and extreme atmospheric records remain finite and explicit about uncertainty',()=>{
  const partial=assessAtmosphere(scan('Nitrogen',1,{AtmosphereComposition:[{Name:'Nitrogen',Percent:10},{Name:'Unknownium',Percent:40}]}))!;
  assert.equal(partial.facts.composition.nitrogen,10);assert.equal(partial.facts.composition.unresolved,90);
  assert.equal(partial.optics!.rayleighProvenance,'illustrative');assert.ok(partial.notes.unknown.length);
  for(const extra of [{SurfacePressure:NaN},{SurfacePressure:-1},{SurfacePressure:1e300,SurfaceGravity:1e-300},
    {SurfaceTemperature:1e300,SurfaceGravity:1e-300},{AtmosphereComposition:[{Name:'Methane',Percent:Infinity}]},
    {SurfaceGravity:0,MassEM:-1},{AtmosphereComposition:undefined}]){
    const input=scan('CarbonDioxide',1,extra),copy=structuredClone(input),a=assessAtmosphere(input)!;
    assert.deepEqual(input,copy);
    if(a.optics)assert.ok([...a.optics.rayleighTau,...a.optics.absorptionTau,...a.optics.hazeTau,a.optics.topAltitude].every(Number.isFinite));
    else assert.ok(a.notes.unknown.length,'invalid model never fabricates optics');
  }
});

test('hot water vapour does not imply an opaque condensed cloud deck',()=>{
  const body:BodyRecord={id:22,name:'SYNTHETIC hot water world',kind:'Planet',scan:scan('Water',5,{PlanetClass:'Water world',SurfaceTemperature:700})};
  const r=terrestrialRecipe(body,'18446744073709551615',true)!;
  assert.ok(r.clouds&&r.clouds.coverage<.8,'no forced 85% cover from bulk boiling');
  assert.ok(r.notes.illustrative.some(n=>/No opaque deck is inferred/.test(n)));
  assert.ok(!r.notes.derived.some(n=>/cloud deck drawn/.test(n)));
  assert.deepEqual(terrestrialRecipe(body,'18446744073709551615',true),r);
});
