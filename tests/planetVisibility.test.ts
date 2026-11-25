import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { planetaryDisplay, visibilityStrength } from '../src/rendering/planetVisibility.ts';
import { getPlanetDisplayMode, setPlanetDisplayMode } from '../src/rendering/planetDisplayView.ts';
import { createPhysicalLightUniforms, patchPhysicalLightShader, writePhysicalLights } from '../src/rendering/physicalLightMaterial.ts';
import { configureAtmosphericLighting, createAtmosphereShell } from '../src/rendering/atmosphereMaterial.ts';
import { assessAtmosphere } from '../src/domain/atmosphereOptics.ts';
import { displayLightSet, systemLightingExposure } from '../src/rendering/lightingDisplay.ts';
import { buildHierarchy } from '../src/domain/hierarchy.ts';
import { computeSystemIllumination } from '../src/domain/stellarRadiometry.ts';
import type { DisplayLightSet } from '../src/rendering/lightingDisplay.ts';

const dim: DisplayLightSet = { status:'known', lights:[
  {direction:{x:1,y:0,z:0},color:[3e-16,0,0],sourceIds:[1]},
  {direction:{x:-1,y:0,z:0},color:[0,0,1e-16],sourceIds:[2]}],
  key:1e-16,gain:.027,observerGain:1,floor:0,merged:{sources:0,visibleFraction:0,directionalError:0} };

test('planet modes default to Exploration and remain one shared session preference',()=>{
  assert.equal(getPlanetDisplayMode(),'exploration');
  setPlanetDisplayMode('physical');assert.equal(getPlanetDisplayMode(),'physical');
  setPlanetDisplayMode('exploration');assert.equal(getPlanetDisplayMode(),'exploration');
});

test('neutral reveal is smooth, finite, exactly absent in Physical/daylight and ordered across dim environments',()=>{
  for(const k of [0,1e-30,1e-16,1e-9,.01,.1,1,1.99,2,5,100,1e308,NaN,Infinity,-1]){
    const s=visibilityStrength(k,'exploration');assert.ok(Number.isFinite(s)&&s>=0&&s<=.7);
    assert.equal(visibilityStrength(k,'physical'),0);
  }
  assert.equal(visibilityStrength(2,'exploration'),0);assert.equal(visibilityStrength(5,'exploration'),0);
  assert.ok(visibilityStrength(1e-16,'exploration')<visibilityStrength(1e-9,'exploration'));
  let previous=0;
  for(let k=1e-22;k<1e3;k*=1.04){
    const day=k+visibilityStrength(k,'exploration');assert.ok(day>=previous);previous=day;
    assert.ok(Math.abs(visibilityStrength(k*(1+1e-5),'exploration')-visibilityStrength(k,'exploration'))<1e-4);
  }
});

test('visibility never recolours or renormalises direct stellar light, mutates facts or creates source slots',()=>{
  const original=structuredClone(dim), assisted=planetaryDisplay(dim,'exploration');
  const {visibility,...physical}=assisted;
  assert.deepEqual(physical,original);assert.deepEqual(dim,original);assert.ok(visibility!.strength>0);
  assert.equal(visibility!.weights.length,2);
  assert.ok(Math.abs(visibility!.weights.reduce((a,b)=>a+b,0)-1)<1e-15);
  assert.ok(visibility!.weights[0]>visibility!.weights[1],'independent luminance-weighted phase directions');
  assert.equal(planetaryDisplay(dim,'physical').visibility!.strength,0);
  assert.deepEqual(planetaryDisplay(dim,'exploration'),assisted,'no camera/time/temporal history');
});

test('mode switches update isolated uniforms and preserve direct physical light and frame rotation',()=>{
  const uniforms=createPhysicalLightUniforms(), rotation=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2);
  writePhysicalLights(uniforms,planetaryDisplay(dim,'exploration'),rotation);
  const colours=uniforms.physicalLightColor.value.map(c=>c.toArray());
  const directions=uniforms.physicalLightDirection.value.map(c=>c.toArray());
  assert.ok(uniforms.planetVisibilityStrength.value>0);assert.equal(uniforms.physicalLightFloor.value.length(),0);
  assert.ok(Math.abs(directions[0][2]+1)<1e-15);
  writePhysicalLights(uniforms,planetaryDisplay(dim,'physical'),rotation);
  assert.equal(uniforms.planetVisibilityStrength.value,0);
  assert.deepEqual(uniforms.physicalLightColor.value.map(c=>c.toArray()),colours);
  assert.deepEqual(uniforms.physicalLightDirection.value.map(c=>c.toArray()),directions);
  writePhysicalLights(uniforms,null);assert.equal(uniforms.planetVisibilityStrength.value,0);
});

test('shared rock/gas shader reveals material colour with phase and never feeds assistance to stellar/atmosphere energy',()=>{
  for(const mode of ['standard','diffuse'] as const){
    // M5 Package E: the bridge also hooks main() (per-star eclipse factors) and the vertex stage.
    const shader={uniforms:{},vertexShader:'#include <common>\n#include <project_vertex>',fragmentShader:'#include <common>\nvoid main() {\n#include <clipping_planes_fragment>\n#include <lights_fragment_end>\nvec3 outgoingLight = totalDiffuse + totalSpecular + totalEmissiveRadiance;'};
    patchPhysicalLightShader(shader as THREE.WebGLProgramParametersWithUniforms,createPhysicalLightUniforms(),mode);
    assert.ok(shader.fragmentShader.includes('planetVisibility( normal )'));
    assert.ok(shader.fragmentShader.includes('diffuseColor.rgb *'));
    assert.ok(shader.fragmentShader.includes('max( dot( N, L ), 0.0 )'));
    assert.ok(shader.fragmentShader.includes('0.08 + 0.92 * phase'));
    assert.ok(shader.fragmentShader.includes('if ( planetVisibilityStrength <= 0.0 ) return 0.0;'));
    assert.ok(!shader.fragmentShader.includes('directLight.color = planetVisibility'));
  }
});

test('Y-only domain illumination and scientific display calibration remain exactly invariant under both modes',()=>{
  const tree=buildHierarchy({address:'18446744073709551615',name:'SYNTHETIC',bodies:[
    {id:1,name:'Y',kind:'Star',scan:{StarType:'Y',SurfaceTemperature:632,Radius:6e7}},
    {id:2,name:'Icy world',kind:'Planet',scan:{PlanetClass:'Icy body',Radius:6e6,Parents:[{Star:1}],SemiMajorAxis:1e11,OrbitalPeriod:1e8,Eccentricity:0,MeanAnomaly:0}}]});
  const utc=Date.parse('2026-11-18T00:00:00Z'), before=computeSystemIllumination(tree,utc,2);
  const base=displayLightSet(before,systemLightingExposure(tree));
  for(const mode of ['physical','exploration'] as const){
    const {visibility,...direct}=planetaryDisplay(base,mode);assert.deepEqual(direct,base);
    assert.deepEqual(computeSystemIllumination(tree,utc,2),before);
    assert.equal(visibility!.strength>0,mode==='exploration');
  }
});

test('unknown illumination can reveal shape without fabricating any stellar source or scientific certainty',()=>{
  const unknown:DisplayLightSet={...dim,status:'unknown',lights:[],key:0,gain:0};
  const assisted=planetaryDisplay(unknown,'exploration'),u=createPhysicalLightUniforms();
  writePhysicalLights(u,assisted);
  assert.equal(assisted.status,'unknown');assert.equal(u.physicalLightCount.value,0);
  assert.ok(u.physicalLightColor.value.every(c=>c.length()===0));
  assert.ok(u.planetVisibilityStrength.value>0);assert.deepEqual(assisted.visibility!.weights,[]);
  assert.equal(planetaryDisplay(unknown,'physical').visibility!.strength,0);
});

test('visibility remains behind gas opacity and cannot illuminate atmospheric scattering or ring sources',()=>{
  const optics=assessAtmosphere({PlanetClass:'High metal content body',AtmosphereType:'Nitrogen',
    AtmosphereComposition:[{Name:'Nitrogen',Percent:100}],SurfacePressure:1e6,SurfaceTemperature:300,SurfaceGravity:10,Radius:6e6})!.optics!;
  const material=new THREE.MeshStandardMaterial(),write=configureAtmosphericLighting(material,optics,'surface');
  const shader={...THREE.ShaderLib.physical,uniforms:{}} as THREE.WebGLProgramParametersWithUniforms;
  material.onBeforeCompile(shader,{} as THREE.WebGLRenderer);write(planetaryDisplay(dim,'exploration'));
  assert.ok(shader.fragmentShader.indexOf('planetVisibility( normal )')<shader.fragmentShader.indexOf('outgoingLight = outgoingLight * atmoT + atmoS;'));
  assert.ok(shader.fragmentShader.includes('directLight.color = physicalLightColor[ i ] * eclipseVis[ i ] * atmoSun('));
  const shell=createAtmosphereShell(optics),sky={...THREE.ShaderLib.basic,uniforms:{}} as THREE.WebGLProgramParametersWithUniforms;
  (shell.mesh.material as THREE.Material).onBeforeCompile(sky,{} as THREE.WebGLRenderer);
  assert.ok(!sky.fragmentShader.includes('planetVisibility('),'no false visible glow in the gas column');
  shell.dispose();material.dispose();
});
