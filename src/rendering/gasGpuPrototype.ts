import * as THREE from 'three';
import { GGG_EMISSION_THRESHOLDS, gasDecodeSrgb, gasStormGeometry, validGasBakeSpec } from '../domain/gasAppearance.ts';
import type { GasBakeSpec } from '../domain/gasAppearance.ts';
import { GAS_PROFILES } from '../domain/gasCatalog.ts';
import { compileSubmissionsDrained, createRetirement, prepareSceneAsync } from './scenePreparation.ts';

/** Context-local gas baker. CPU goldens and persistence namespace remain unchanged. */
/** gas-gpu-layers-3: gas-layers-4 style branch. */
export const GAS_GPU_PROTOTYPE_VERSION = 'gas-gpu-layers-3';
export const GAS_GPU_STRIPE_PIXELS = 65_536;
export const GAS_GPU_MAX_LIVE_BYTES = 24 * 1024 * 1024;
const MODES = ['ribbons','plumes','billows','veils','cells','decks','strata','belts'] as const;

export function gasGpuInputs(spec: GasBakeSpec, width: number, height: number) {
  if (!validGasBakeSpec(spec) || !Number.isInteger(spec.noiseSeed) || spec.noiseSeed < 0 || spec.noiseSeed > 0xffffffff ||
      !Number.isInteger(width) || !Number.isInteger(height) || width < 2 || width > 2048 || height < 2 || height > 1024 ||
      (spec.bloomColor !== null && (spec.bloomColor.length !== 3 || !spec.bloomColor.every(c => Number.isFinite(c) && c >= 0 && c <= 255)))) {
    throw new RangeError('Unsupported GPU gas bake recipe or dimensions');
  }
  const p = GAS_PROFILES[spec.study];
  // Storm geometry computed once in double precision by the SAME function as
  // gasSampler; uniform float conversion is the only change to those inputs.
  const g = gasStormGeometry(spec);
  // The count is the geometry's (a gas-layers-3 style may exceed spec.storms).
  const count = g.lon.length;
  const storms = Array.from({ length: 64 }, (_, i) => i >= count ? new THREE.Vector4()
    : new THREE.Vector4(g.lon[i], g.lat[i], g.width[i], g.height[i]));
  const stormStyle = Array.from({ length: 64 }, (_, i) => i >= count ? new THREE.Vector2() : new THREE.Vector2(g.tint[i], g.weight[i]));
  return {
    size: { value: new THREE.Vector2(width, height) }, seed: { value: spec.noiseSeed >>> 0 },
    stormCount: { value: count }, storms: { value: storms }, stormStyle: { value: stormStyle }, mode: { value: MODES.indexOf(p.mode) },
    frequencies: { value: new THREE.Vector4(p.jets * spec.jets, p.filaments * spec.filaments, p.twist, p.warp) },
    tone: { value: new THREE.Vector4(spec.contrast, spec.saturation, spec.lightness, spec.study === 'olive' ? -0.19 : 0.1) },
    polarOnset: { value: spec.polarOnsetDeg === null ? -1 : spec.polarOnsetDeg * Math.PI / 180 },
    hood: { value: new THREE.Vector4(p.hood[0], p.hood[1], p.hood[2], p.hoodStrength) },
    palette: { value: p.palette.map(c => new THREE.Vector3(c[0], c[1], c[2])) },
    bloom: { value: new THREE.Vector4(spec.bloomColor?.[0] ?? 0, spec.bloomColor?.[1] ?? 0, spec.bloomColor?.[2] ?? 0, spec.bloom) },
    // Fixed-size layer uniforms, ALWAYS present (zero when the
    // spec has no layers), so one retained program serves both namespaces.
    // gas-layers-3 bakes its own haze/deep colours and green strength; green
    // placement and Package B layer fields stay untouched.
    ...layerInputs(spec.layers?.style ? { ...spec.layers, hazeColor: spec.layers.style.layerHaze, deepColor: spec.layers.style.layerDeep,
      green: spec.layers.style.greenStrength } : spec.layers ?? null),
    ...styleInputs(spec)
  };
}

/** gas-layers-3 style uniforms: ALWAYS present (styleOn 0 without a style).
 * Colours are passed in LINEAR light computed with the CPU's exact decode. */
function styleInputs(spec: GasBakeSpec) {
  const st = spec.layers?.style ?? null, l = spec.layers;
  const lin = (c: readonly number[]) => new THREE.Vector3(gasDecodeSrgb(c[0]), gasDecodeSrgb(c[1]), gasDecodeSrgb(c[2]));
  // Visible layer j shows rung 6 - j (CPU styleSampler depth order).
  const layerColor = Array.from({ length: 7 }, (_, j) => {
    if (!st || !l) return new THREE.Vector3();
    const c = lin(st.groupColors[st.groups[6 - j]]);
    return c.multiplyScalar(1 + l.tones[6 - j]);
  });
  const th = GGG_EMISSION_THRESHOLDS[l?.greenMode ?? 0];
  const T = st?.turbulence ?? 0;
  return {
    styleOn: { value: st ? 1 : 0 }, layerColor: { value: layerColor },
    stormLight: { value: st ? lin(st.stormLight) : new THREE.Vector3() }, stormDark: { value: st ? lin(st.stormDark) : new THREE.Vector3() },
    stormAccent: { value: st ? lin(st.stormAccent) : new THREE.Vector3() }, polarColor: { value: st ? lin(st.polarColor) : new THREE.Vector3() },
    // (turbulence, sharpness factor, edge factor, contrast factor)
    styleA: { value: new THREE.Vector4(T, 1 + (st?.sharpness ?? 0) * 1.6, 1 + (st?.sharpness ?? 0) * 1.2, (st?.contrast ?? 0) * 1.1 * spec.contrast) },
    // (mottle, towers, filament factor, grouping)
    styleB: { value: new THREE.Vector4(st?.mottle ?? 0, st?.towers ?? 0, 0.035 * (0.3 + 1.4 * (st?.filaments ?? 0)), st?.grouping ?? 0) },
    // (equator, equator target, polar strength, waves)
    styleC: { value: new THREE.Vector4(st?.equator ?? 0, (st?.equatorSign ?? 1) > 0 ? 0.92 : 0.08, st?.polar ?? 0, st?.waves ?? 0) },
    // (wave number, asymmetry, twist factor, unused)
    styleD: { value: new THREE.Vector4(st?.waveK ?? 0, st?.asymmetry ?? 0, (0.55 + 0.45 * T) * (st?.calm ? 0.5 : 1), 0) },
    // (billows, unused...)
    styleE: { value: new THREE.Vector4(st?.billows ?? 0, 0, 0, 0) },
    emitThresholds: { value: new THREE.Vector4(th[0], th[1], 0, 0) }
  };
}

function layerInputs(l: GasBakeSpec['layers']) {
  const v4 = (c: readonly number[] | undefined, w: number) => new THREE.Vector4(c?.[0] ?? 0, c?.[1] ?? 0, c?.[2] ?? 0, w);
  return {
    layersOn: { value: l ? 1 : 0 }, layerSeed: { value: (l?.seed ?? 0) >>> 0 },
    tonesA: { value: new THREE.Vector4(l?.tones[0] ?? 0, l?.tones[1] ?? 0, l?.tones[2] ?? 0, l?.tones[3] ?? 0) },
    tonesB: { value: new THREE.Vector4(l?.tones[4] ?? 0, l?.tones[5] ?? 0, l?.tones[6] ?? 0, 0) },
    hazeP: { value: v4(l?.hazeColor, l?.haze ?? 0) }, deepP: { value: v4(l?.deepColor, l?.deep ?? 0) },
    greenP: { value: v4(l?.greenColor, l?.green ?? 0) },
    greenQ: { value: new THREE.Vector4(l?.greenMode ?? 0, l?.greenLayer ?? 0, l?.greenCoverage ?? 0, l?.emission ?? 0) },
    companionP: { value: v4(l?.companionColor, l?.companion ?? 0) }
  };
}

/** A retained Three program caches the original uniform dictionary and its
 * upload sequence. Never replace that dictionary after compilation. Keep the
 * uniform wrappers stable as well; only their values change between recipes.
 * The explicit upload flag also covers consecutive draws of the same material. */
export function applyGasGpuInputs(material: THREE.RawShaderMaterial, inputs: ReturnType<typeof gasGpuInputs>): void {
  for (const [name, input] of Object.entries(inputs)) {
    const existing = material.uniforms[name];
    if (existing) existing.value = input.value;
    else material.uniforms[name] = input;
  }
  material.uniformsNeedUpdate = true;
}

export const GAS_GPU_VERTEX = `
precision highp float;
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

export const GAS_GPU_FRAGMENT = `
precision highp float;
precision highp int;
uniform vec2 size;
uniform uint seed;
uniform int stormCount, mode;
uniform vec4 storms[64], frequencies, tone, hood, bloom;
uniform vec2 stormStyle[64];
uniform int styleOn;
uniform vec3 layerColor[7];
uniform vec3 stormLight, stormDark, stormAccent, polarColor;
uniform vec4 styleA, styleB, styleC, styleD, styleE, emitThresholds;
uniform vec3 palette[3];
uniform float polarOnset;
uniform int layersOn;
uniform uint layerSeed;
uniform vec4 tonesA, tonesB, hazeP, deepP, greenP, greenQ, companionP;
out vec4 outColor;
const float PI = 3.141592653589793;
float sat(float v) { return clamp(v, 0.0, 1.0); }
float sm(float v) { return v*v*(3.0-2.0*v); }
float nHash(ivec3 p, uint s) {
  uint h = uint(p.x)*374761393u ^ uint(p.y)*668265263u ^ uint(p.z)*2147483647u ^ s;
  h = (h ^ (h >> 13u))*1274126177u;
  return float(h ^ (h >> 16u))/4294967295.0;
}
float n3(vec3 p, uint s) {
  ivec3 i=ivec3(floor(p)); vec3 f=fract(p); f=f*f*(3.0-2.0*f);
  float a=mix(nHash(i,s),nHash(i+ivec3(1,0,0),s),f.x);
  float b=mix(nHash(i+ivec3(0,1,0),s),nHash(i+ivec3(1,1,0),s),f.x);
  float c=mix(nHash(i+ivec3(0,0,1),s),nHash(i+ivec3(1,0,1),s),f.x);
  float d=mix(nHash(i+ivec3(0,1,1),s),nHash(i+ivec3(1,1,1),s),f.x);
  return mix(mix(a,b,f.y),mix(c,d,f.y),f.z);
}
float field(float x,float y,float z,float s,float ys,uint offset) {
  return n3(vec3(x*s,y*s*ys,z*s),seed+offset);
}
vec3 decodeSRGB(vec3 c) {
  return mix(c/12.92,pow((c+0.055)/1.055,vec3(2.4)),step(vec3(0.04045),c));
}
// gas-layers-1: CPU gasDecodeSrgb / gasEncodeSrgb (0-255 codes <-> linear).
vec3 linFromCode(vec3 code) { return decodeSRGB(clamp(code/255.0,0.0,1.0)); }
vec3 codeFromLin(vec3 l) {
  l=clamp(l,0.0,1.0);
  // max() keeps pow's argument positive in the unselected branch (ANGLE/D3D11).
  return 255.0*mix(12.92*l,1.055*pow(max(l,vec3(0.0031308)),vec3(1.0/2.4))-0.055,step(vec3(0.0031308),l));
}
float layerTone(int i) {
  return i==0?tonesA.x:i==1?tonesA.y:i==2?tonesA.z:i==3?tonesA.w:i==4?tonesB.x:i==5?tonesB.y:tonesB.z;
}
float ln3(float x,float y,float z,uint offset) { return n3(vec3(x,y,z),layerSeed+offset); }
// gas-layers-3 (Issue #102 Package C): CPU styleSampler mirror. Returns the
// rounded sRGB codes (rgb) and the emission (a). Change together.
vec4 styled(float u, float v) {
  float lat0=(v-0.5)*PI, lat=lat0, lon=u*2.0*PI;
  float polar=(v==0.0 || v==1.0) ? 0.0 : cos(lat);
  float eye=0.0,rim=0.0,lightW=0.0,darkW=0.0,accentW=0.0,gEnv=0.0,gArm=0.0;
  float twist=frequencies.z*styleD.z;
  for(int i=0;i<stormCount;i++) {
    vec4 st=storms[i];
    float cosLat=cos(st.y), dy=lat-st.y, yy=dy/st.w;
    if(yy*yy>12.0) continue;
    float d0=lon-st.x, dx=(d0-6.283185307179586*floor(d0/6.283185307179586+0.5))*cosLat;
    float xx=dx/st.z, r2=xx*xx+yy*yy;
    if(r2>12.0) continue;
    float angle=(i%2==0?1.0:-1.0)*twist*exp(-r2*0.65)*polar*min(1.0,(12.0-r2)*0.25);
    float cs=cos(angle),sn=sin(angle);
    lon+=((xx*cs-yy*sn)*st.z-dx)/cosLat*polar;
    lat+=((xx*sn+yy*cs)*st.w-dy)*polar;
    float fade=smoothstep(0.0,0.25,polar);
    eye+=exp(-r2*7.0)*tone.w*fade;
    float ring=sqrt(r2)-0.9;
    rim+=exp(-ring*ring*24.0)*0.065*fade;
    float body=exp(-r2*2.2)*stormStyle[i].y*fade, tint=stormStyle[i].x;
    gEnv+=exp(-r2*1.1)*fade;
    float inv=1.0/max(r2,1e-6), ph=-3.5*sqrt(r2)*(i%2==0?1.0:-1.0);
    float arm=((xx*xx-yy*yy)*cos(ph)-2.0*xx*yy*sin(ph))*inv;
    gArm+=exp(-r2*1.1)*fade*(0.5+0.5*arm*smoothstep(0.05,0.5,r2));
    if(tint>1.5) accentW+=body; else if(tint>0.0) lightW+=body; else darkW+=body;
  }
  float c=cos(lat),x=c*cos(lon),y=sin(lat),z=c*sin(lon);
  float T=styleA.x;
  float broad=field(x,y,z,3.2,1.0,0u)-0.5;
  float medium=field(x,y,z,11.0,1.5,19u)-0.5;
  float small=field(x,y,z,33.0,2.0,31u)-0.5;
  float flow=lat+polar*(broad*frequencies.w*(0.35+1.3*T)+medium*0.046*(0.4+1.2*T)+small*0.012*(0.4+1.2*T));
  flow+=flow*styleD.y*0.18*clamp(flow*3.0,-1.0,1.0);
  flow+=polar*styleC.w*0.014*sin(lon*styleD.x+medium*6.0);
  float wy=sin(flow);
  float wispsLo=((field(x,wy,z,22.0,5.0,79u)-0.5)*0.17
    +(field(x,wy,z,55.0,3.0,83u)-0.5)*0.095)*(0.25+1.1*T);
  float wisps=wispsLo+(field(x,wy,z,130.0,1.5,89u)-0.5)*0.045*(0.25+1.1*T);
  float fil=sin(flow*frequencies.y+medium*12.0+small*4.0)*styleB.z*polar;
  float jets=n3(vec3(0.0,flow*frequencies.x,0.0),seed+107u);
  float grp=n3(vec3(0.0,flow*frequencies.x*0.29,0.0),seed+109u);
  float band=jets+(grp-jets)*styleB.w*0.6;
  band+=(styleC.y-band)*styleC.x*exp(-lat0*lat0*20.0);
  float mottle=styleB.x>0.0 ? ((field(x,wy,z,6.5,1.4,167u)-0.5)*0.75+(field(x,wy,z,17.0,1.2,163u)-0.5)*0.35)*styleB.x : 0.0;
  float towers=styleB.y>0.0 ? sm(sat((field(x,wy,z,13.0,1.6,173u)-0.48)*2.4))*styleB.y : 0.0;
  float billow=0.0, billowLo=0.0;
  if(styleE.x>0.0) {
    float b1=1.0-abs(field(x,wy,z,38.0,1.2,241u)*2.0-1.0), b2=1.0-abs(field(x,wy,z,85.0,1.1,251u)*2.0-1.0);
    float zone=styleE.x*(0.5+0.5*sat((band-0.35)*2.5));
    billow=(b1*b1*0.6+b2*b2*0.4-0.6)*zone;
    billowLo=(b1*b1*0.6-0.36)*zone;
  }
  float L=sat(0.5+(band-0.5)*styleA.y*0.95+mottle*0.3+wisps*0.8)*6.0;
  int i0=min(5,int(floor(L)));
  float tf=sm(sat((L-float(i0)-0.5)*styleA.z+0.5));
  vec3 l=mix(layerColor[i0],layerColor[i0+1],tf);
  float value=(band-0.5)*0.65+wisps+fil+mottle*0.7+towers*0.5+billow*0.45+eye+rim;
  float k0=1.0+value*styleA.w;
  l*=k0>1.0 ? 1.0+(k0-1.0)/k0 : max(0.35,k0);
  float wl=min(1.0,lightW), wd=min(1.0,darkW), wa=min(1.0,accentW);
  if(wl>0.0) l=mix(l,stormLight,wl);
  if(wd>0.0) l=mix(l,stormDark,wd);
  if(wa>0.0) l=mix(l,stormAccent,wa);
  float hw=0.0;
  if(polarOnset>=0.0) {
    hw=smoothstep(polarOnset-0.1,polarOnset+0.1,abs(lat0));
    if(hw>0.0) {
      float eddies=field(x,y,z,8.0,1.0,211u)-0.5;
      float cy=sat(1.0-abs(field(x,y,z,21.0,1.0,223u)-0.5)*4.5), cyclones=cy*cy*cy;
      float fine=field(x,y,z,47.0,1.0,227u)-0.5;
      l=mix(l,polarColor,hw*styleC.z);
      l*=max(0.35,1.0+(eddies*0.38+cyclones*0.16+fine*0.12)*hw*(0.4+styleA.w*0.6));
    }
  }
  if(tone.y!=1.0 || tone.z!=1.0) {
    float lum=dot(l,vec3(0.2126,0.7152,0.0722));
    l=(vec3(lum)+(l-vec3(lum))*tone.y)*tone.z;
  }
  // gas-layers-4: CPU styleSampler mirror (deep clearings, radioplankton field).
  float density=sat(0.5+((band-0.5)*0.65+wispsLo+mottle*0.7+towers*0.5+billowLo*0.45+eye+rim)*1.6);
  float bandLo=sat(0.5+(grp-0.5)*1.5);
  float densityLo=sat(0.5+((bandLo-0.5)*0.65+mottle*0.7)*1.6);
  if(deepP.w>0.0) {
    float clear=smoothstep(0.52,0.8,ln3(x*3.5,wy*16.0,z*3.5,5u));
    // Descending ramps as 1-smoothstep(lo,hi,x): GLSL leaves edge0>edge1 undefined
    // (identical to the CPU helper's reversed-edge result, since smooth(1-t)=1-smooth(t)).
    float belt=1.0-smoothstep(0.32,0.62,band);
    float w=deepP.w*0.5*clear*(0.3+0.7*belt)*(0.45+0.55*density)*(1.0-hw);
    l=mix(l,linFromCode(deepP.xyz)*(0.7+0.6*density),w);
  }
  float m=0.0, p=0.0;
  if(greenP.w>0.0) {
    float cv=greenQ.z, gL=greenQ.y;
    int gm=int(greenQ.x+0.5);
    float Ls=bandLo*6.0;
    float streak=ln3(x*4.0,wy*12.0,z*4.0,13u);
    if(gm==0) p=smoothstep(0.5-cv*0.25,0.8-cv*0.25,ln3(x*2.2,wy*4.5,z*2.2,11u))*(0.45+0.55*densityLo)*(0.7+0.3*streak);
    else if(gm==1) p=(1.0-smoothstep(0.3,2.0,abs(Ls-gL)))*(0.35+0.65*streak)*(0.5+0.5*densityLo)
      +gEnv*0.5*cv*(1.0-smoothstep(0.8,2.5,abs(Ls-gL)))*(0.4+0.6*streak);
    else if(gm==2) p=smoothstep(0.18,0.62,ln3(x*1.6,wy*5.0,z*1.6,17u)+cv*0.35)*(0.35+0.65*densityLo)
      *(0.55+0.45*(1.0-smoothstep(0.3,1.8,abs(Ls-gL))))*(0.75+0.25*streak);
    else if(gm==3) {
      float rn=ln3(x*1.5+medium*0.35,wy*9.0+medium*0.5,z*1.5-medium*0.35,37u)*2.0-1.0, ridge=1.0-rn*rn;
      p=smoothstep(0.62,1.0,ridge)*smoothstep(0.6-cv*0.2,0.9-cv*0.2,ln3(x*2.0,wy*8.0,z*2.0,41u))*(0.5+0.5*densityLo);
    } else if(gm==4) p=(1.0-smoothstep(0.0,1.8,abs(Ls-gL)))*smoothstep(0.3,0.68,ln3(x*3.0,wy*12.0,z*3.0,31u))*(0.55+0.45*densityLo)*(0.7+0.3*cv);
    else {
      float swirl=ln3(x*8.0,wy*8.0,z*8.0,43u);
      p=smoothstep(0.12+0.2*(swirl-0.5),0.75,gEnv)*(0.15+0.85*smoothstep(0.3,0.75,swirl*0.6+densityLo*0.5))
        *(0.3+0.7*smoothstep(0.1,0.9,gArm/max(gEnv,1e-4)));
    }
    p=sat(p);
    if(companionP.w>0.0) {
      float t=companionP.w*smoothstep(0.35,0.65,ln3(x*3.0,wy*5.0,z*3.0,7u))*(1.0-p);
      l=mix(l,linFromCode(companionP.xyz),t);
    }
    m=p*greenP.w;
    l=mix(l,linFromCode(greenP.xyz)*(0.55+0.9*density),m);
  }
  float hz=0.0;
  if(hazeP.w>0.0) {
    hz=hazeP.w*(0.6+0.4*ln3(x*2.0,wy*5.0,z*2.0,23u));
    l=mix(l,linFromCode(hazeP.xyz),hz);
  }
  float emit=0.0;
  // Emission ramp widened on coarser maps (CPU gasEmissionRampWidening).
  float aa=min(0.6,max(0.0,0.25*(2048.0/size.x-1.0)));
  if(m>0.0) emit=sat(smoothstep(emitThresholds.x,emitThresholds.y+2.0*aa,p)*(0.55+0.45*densityLo)*greenQ.w*(1.0-hz*0.8));
  return vec4(codeFromLin(l),emit);
}
void main() {
  // Exact CPU sampling grid, not conventional pixel-centre UVs. DataTexture
  // and render target both store the south pole at row zero.
  float u=(gl_FragCoord.x-0.5)/size.x, v=(gl_FragCoord.y-0.5)/(size.y-1.0);
  if(styleOn==1) {
    vec4 s=styled(u,v);
    vec3 code=clamp(floor(s.rgb+0.5),0.0,255.0)/255.0;
    outColor=vec4(decodeSRGB(code),(255.0-floor(255.0*s.a+0.5))/255.0);
    return;
  }
  float lat0=(v-0.5)*PI, lat=lat0, lon=u*2.0*PI;
  // At the two exact poles, suppress floating-point cos(pi/2) residue.
  float polar=(v==0.0 || v==1.0) ? 0.0 : cos(lat);
  float eye=0.0,rim=0.0;
  for(int i=0;i<stormCount;i++) {
    vec4 st=storms[i];
    float cosLat=cos(st.y), dy=lat-st.y, yy=dy/st.w;
    if(yy*yy>12.0) continue;
    float dx=atan(sin(lon-st.x),cos(lon-st.x))*cosLat;
    float xx=dx/st.z, r2=xx*xx+yy*yy;
    if(r2>12.0) continue;
    float angle=(i%2==0?1.0:-1.0)*frequencies.z*exp(-r2*0.65)*polar;
    float cs=cos(angle),sn=sin(angle);
    lon+=((xx*cs-yy*sn)*st.z-dx)/cosLat*polar;
    lat+=((xx*sn+yy*cs)*st.w-dy)*polar;
    eye+=exp(-r2*7.0)*tone.w;
    float ring=sqrt(r2)-0.9;
    rim+=exp(-ring*ring*24.0)*0.065;
  }
  float c=cos(lat),x=c*cos(lon),y=sin(lat),z=c*sin(lon);
  // CPU storm eye/rim terms can vary at poles; retain those terms rather than
  // imposing a new artistically different polar cap.
  float broad=field(x,y,z,3.2,1.0,0u)-0.5;
  float medium=field(x,y,z,11.0,1.5,19u)-0.5;
  float small=field(x,y,z,33.0,2.0,31u)-0.5;
  float flow=lat+polar*(broad*frequencies.w+medium*0.046+small*0.012);
  float wy=sin(flow);
  float wisps=(field(x,wy,z,22.0,5.0,79u)-0.5)*0.17
    +(field(x,wy,z,55.0,3.0,83u)-0.5)*0.095
    +(field(x,wy,z,130.0,1.5,89u)-0.5)*0.045;
  float filaments=sin(flow*frequencies.y+medium*12.0+small*4.0)*0.035*polar;
  float jets=n3(vec3(0.0,flow*frequencies.x,0.0),seed+107u);
  float value;
  if(mode==0) {
    float lanes=pow(sat(1.0-abs(jets-0.43)*9.0),2.0);
    value=0.66-lanes*0.27+(jets-0.5)*0.35+wisps+filaments+eye+rim;
  } else if(mode==1) {
    float plumes=(field(x,wy,z,8.0,2.0,131u)-0.5)*0.35+(field(x,y,z,18.0,1.0,137u)-0.5)*0.16;
    float fronts=pow(sat(1.0-abs(jets+medium*0.4-0.5)*6.0),3.0);
    value=0.42+(jets-0.5)*0.42+plumes+fronts*0.22+wisps*1.2+filaments*0.6+eye+rim;
  } else if(mode==2) {
    float deck=sm(sat((jets+medium*0.22-0.25)*2.6));
    value=0.55+deck*0.23+(field(x,wy,z,13.0,2.5,157u)-0.5)*0.25+wisps*0.8+filaments+eye+rim;
  } else if(mode==3) {
    value=0.48+(jets-0.5)*0.25+broad*0.13+wisps*0.65+filaments*0.55+eye+rim*0.6;
  } else if(mode==4) {
    float convection=abs(field(x,y,z,16.0,1.8,163u)-0.5)*0.55;
    value=0.58+(jets-0.5)*0.3+convection+(field(x,wy,z,7.0,2.0,167u)-0.5)*0.3+wisps+filaments+eye+rim;
  } else if(mode==5) {
    float zone=sm(sat((jets+broad*0.3-0.3)*2.0));
    float towers=sm(sat((field(x,wy,z,13.0,1.6,173u)-0.45)*2.2));
    float puffs=field(x,wy,z,40.0,1.5,179u)-0.5;
    value=0.42+zone*0.2+towers*(0.1+zone*0.12)+puffs*0.05+(field(x,wy,z,9.0,2.2,181u)-0.5)*0.16+
      wisps*0.55+filaments*0.45+eye+rim*0.7;
  } else if(mode==6) {
    float layers=n3(vec3(0.0,flow*frequencies.x*0.5,0.0),seed+191u);
    float shear=pow(sat(1.0-abs(jets-0.5)*14.0),4.0);
    value=0.53+(layers-0.5)*0.34+(jets-0.5)*0.12-shear*0.14+wisps*0.35+filaments*0.3+eye*0.6+rim*0.4;
  } else {
    float belts=sm(sat((jets-0.36)*3.5));
    float feathers=abs(field(x,wy,z,38.0,4.0,151u)-0.5)*0.28;
    value=0.77-belts*0.44+wisps*1.3+filaments-feathers+eye+rim;
  }
  value=0.5+(value-0.5)*tone.x;
  float hw=0.0;
  if(polarOnset>=0.0) {
    hw=smoothstep(polarOnset-0.1,polarOnset+0.1,abs(lat0));
    if(hw>0.0) {
      float eddies=field(x,y,z,8.0,1.0,211u)-0.5;
      float cyclones=pow(sat(1.0-abs(field(x,y,z,21.0,1.0,223u)-0.5)*4.5),3.0);
      float fine=field(x,y,z,47.0,1.0,227u)-0.5;
      value=mix(value,0.5+(value-0.5)*0.3+eddies*0.38+cyclones*0.16+fine*0.12,hw);
    }
  }
  value=sat(value);
  vec3 rgb=value<0.5?mix(palette[0],palette[1],value*2.0):mix(palette[1],palette[2],value*2.0-1.0);
  rgb=mix(rgb,hood.xyz,hw*hood.w);
  if(bloom.w>0.0) {
    float patches=smoothstep(0.55,0.75,field(x,wy,z,7.0,1.7,229u));
    float edge=sat(1.0-abs(jets-0.5)*3.0);
    rgb=mix(rgb,bloom.xyz,bloom.w*patches*(0.35+0.65*edge)*0.4);
  }
  float lum=dot(rgb,vec3(0.2126,0.7152,0.0722));
  rgb=(vec3(lum)+(rgb-vec3(lum))*tone.y)*tone.z;
  float emit=0.0;
  if(layersOn==1) {
    // gas-layers-1 (Issue #102): linear-light composition, CPU mirror.
    vec3 l=linFromCode(rgb);
    float L=sat(jets*0.7+value*0.3)*6.0;
    int i0=min(5,int(floor(L)));
    float tf=sm(L-float(i0));
    float t0=layerTone(i0);
    l*=1.0+t0+(layerTone(i0+1)-t0)*tf;
    if(deepP.w>0.0) {
      float w=deepP.w*0.55*smoothstep(0.58,0.8,ln3(x*5.0,wy*9.0,z*5.0,5u))*(1.0-hw);
      l=mix(l,linFromCode(deepP.xyz),w);
    }
    float m=0.0;
    if(greenP.w>0.0) {
      float c=greenQ.z;
      int gm=int(greenQ.x+0.5);
      float band=sat(1.0-abs(L-greenQ.y)*1.2);
      if(companionP.w>0.0) {
        float t=companionP.w*smoothstep(0.35,0.65,ln3(x*3.0,wy*5.0,z*3.0,7u))*(1.0-band);
        l=mix(l,linFromCode(companionP.xyz),t);
      }
      if(gm==0) m=smoothstep(0.62-c*0.3,0.74-c*0.3,ln3(x*2.6,wy*4.0,z*2.6,11u));
      else if(gm==1) m=smoothstep(0.25,0.75,band*(0.6+0.8*ln3(x*9.0,wy*14.0,z*9.0,13u))+abs(eye)*2.0*c);
      else if(gm==2) m=smoothstep(0.15,0.45,ln3(x*1.8,wy*3.0,z*1.8,17u)+c*0.4-0.2);
      else if(gm==3) {
        float f=sat(1.0-abs(sin(flow*frequencies.y*0.3+medium*9.0+small*3.0)));
        float f2=f*f,f4=f2*f2;
        m=f4*f4*f2*smoothstep(0.55-c*0.4,0.75-c*0.4,ln3(x*4.0,wy*6.0,z*4.0,17u));
      } else if(gm==4) m=sat(1.0-abs(L-greenQ.y)*2.2)*(0.7+0.3*c);
      else m=sat(abs(eye)*6.0);
      m=sat(m)*greenP.w;
      l=mix(l,linFromCode(greenP.xyz),m);
    }
    float hz=0.0;
    if(hazeP.w>0.0) {
      hz=hazeP.w*(0.6+0.4*ln3(x*2.0,wy*5.0,z*2.0,23u));
      l=mix(l,linFromCode(hazeP.xyz),hz);
    }
    float core=smoothstep(0.55,0.9,m);
    if(core>0.0) emit=sat(core*greenQ.w*smoothstep(0.66,0.88,ln3(x*6.0,wy*8.0,z*6.0,19u))*(1.0-hz*0.8));
    rgb=codeFromLin(l);
  }
  // The CPU map stores rounded sRGB codes. The SRGB8_ALPHA8 attachment
  // encodes linear fragment output; normal map sampling decodes it again.
  // Alpha is LINEAR in SRGB8_ALPHA8: the inverted emission mask, quantised as on the CPU.
  rgb=clamp(floor(rgb+0.5),0.0,255.0)/255.0;
  outColor=vec4(decodeSRGB(rgb),(255.0-floor(255.0*emit+0.5))/255.0);
}
`;

export function gasGpuMipBytes(width: number, height: number): number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > 2048 || height > 1024)
    throw new RangeError('Unsupported texture dimensions');
  let bytes = 0;
  for (;;) {
    bytes += width * height * 4;
    if (width === 1 && height === 1) return bytes;
    width = Math.max(1, Math.floor(width / 2)); height = Math.max(1, Math.floor(height / 2));
  }
}

export function gasGpuStripes(width: number, height: number) {
  gasGpuMipBytes(width, height);
  const rows = Math.max(1, Math.floor(GAS_GPU_STRIPE_PIXELS / width));
  return Array.from({ length: Math.ceil(height / rows) }, (_, i) => ({
    y: i * rows, height: Math.min(rows, height - i * rows)
  }));
}

export interface GasGpuMap {
  readonly target: THREE.WebGLRenderTarget;
  readonly texture: THREE.Texture;
  readonly milliseconds: number;
  readonly prepareMs: number;
  readonly stripes: number;
  readonly bytes: number;
  readonly maxSubmitMs: number;
  dispose(): void;
}
const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
/** Log label for GL errors that were already pending when a bake began to draw. */
export const GAS_GPU_PRIOR_ERROR_LABEL = 'GPU gas: earlier GL error cleared before the bake';
/** More than the distinct error flags a WebGL2 context can hold. */
export const GAS_GPU_PRIOR_ERROR_READS = 8;
/** WebGL's error flags are sticky and shared by the whole context, so one left
 * by earlier drawing would otherwise be read after the last stripe and blamed
 * on the bake. Reading clears them. */
function clearPriorGlErrors(gl: WebGL2RenderingContext) {
  const errors: number[] = [];
  while (errors.length < GAS_GPU_PRIOR_ERROR_READS) {
    const error = gl.getError();
    if (error === gl.NO_ERROR) break;
    errors.push(error);
  }
  if (errors.length) console.warn(GAS_GPU_PRIOR_ERROR_LABEL + ': ' + errors.join(', '));
}
let pageBusy = false;
let submitting = false;
/** Page-wide guard against overlapping paced uploads/sky submissions. */
export const gasGpuSubmissionPending = () => submitting;
const ownedRenderers = new WeakSet<THREE.WebGLRenderer>();
async function drain(gl: WebGL2RenderingContext) {
  const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  if (!fence) throw new Error('GPU fence unavailable');
  gl.flush();
  const start = performance.now();
  try {
    for (;;) {
      if (gl.isContextLost()) throw new Error('GPU context lost');
      const result = gl.clientWaitSync(fence, 0, 0);
      if (result === gl.ALREADY_SIGNALED || result === gl.CONDITION_SATISFIED) return;
      if (result === gl.WAIT_FAILED || performance.now() - start > 15_000) throw new Error('GPU fence failed or timed out');
      await tick();
    }
  } finally { if (!gl.isContextLost()) gl.deleteSync(fence); }
}

/** One retained bake material per context; no cross-context texture sharing.
 * No unbounded queue. Caller may retry a busy request or use its CPU fallback.
 * Caller must serialize with its own draws/uploads via canSubmit. This is
 * used by both live views and the isolated research fixture.
 * The one-time program preparation waits on `canPrepare`
 * (default: canSubmit). Live views pass a gate without the frame permit
 * that opens once the viewer has submitted its own scene preparation, so on
 * a cold shader cache this program compiles right after (and alongside) a
 * new scene's programs (KHR_parallel_shader_compile) instead of after its
 * first draw, and never ahead of them. */
/** Three's reverse-depth renderer updates the camera projection on first
 * draw. A bare Camera lacks updateProjectionMatrix. Use a real projection
 * camera even though this raw fullscreen vertex shader writes clip space. */
export function createGasBakeCamera(): THREE.OrthographicCamera {
  return new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10);
}

export class GasGpuPrototype {
  private readonly scene = new THREE.Scene();
  private readonly camera = createGasBakeCamera();
  private readonly geometry = new THREE.PlaneGeometry(2, 2);
  private readonly material = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3, vertexShader: GAS_GPU_VERTEX, fragmentShader: GAS_GPU_FRAGMENT,
    depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false
  });
  private readonly maps = new Set<GasGpuMap>();
  private active: Promise<GasGpuMap> | null = null;
  private closed = false;
  private prepared = false;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly retirement: ReturnType<typeof createRetirement>;
  private readonly budgetBytes: number;
  private readonly maxMaps: number;
  constructor(renderer: THREE.WebGLRenderer, budgetBytes = GAS_GPU_MAX_LIVE_BYTES, maxMaps = 4) {
    this.budgetBytes = budgetBytes;
    this.maxMaps = maxMaps;
    if (ownedRenderers.has(renderer)) {
      this.material.dispose(); this.geometry.dispose();
      throw new Error('A GPU gas prototype already owns this renderer');
    }
    ownedRenderers.add(renderer);
    this.renderer = renderer;
    this.retirement = createRetirement(renderer);
    const mesh = new THREE.Mesh(this.geometry, this.material);
    mesh.frustumCulled = false; this.scene.add(mesh);
  }
  get residentBytes() { return [...this.maps].reduce((n, m) => n + m.bytes, 0); }
  bake(spec: GasBakeSpec, width: number, height: number, signal?: AbortSignal,
    canSubmit: () => boolean = () => true, canPrepare: () => boolean = canSubmit): Promise<GasGpuMap> {
    if (this.closed || this.active || pageBusy) return Promise.reject(new Error('GPU gas prototype closed or busy'));
    this.active = this.run(spec, width, height, signal, canSubmit, canPrepare).finally(() => { this.active = null; pageBusy = false; });
    return this.active;
  }
  private async run(spec: GasBakeSpec, width: number, height: number, signal: AbortSignal | undefined,
    canSubmit: () => boolean, canPrepare: () => boolean): Promise<GasGpuMap> {
    pageBusy = true;
    const renderer = this.renderer, gl = renderer.getContext() as WebGL2RenderingContext;
    const check = () => {
      signal?.throwIfAborted();
      if (this.closed || gl.isContextLost()) throw new Error('GPU gas prototype closed or context lost');
    };
    check();
    const uniforms = gasGpuInputs(spec, width, height), bytes = gasGpuMipBytes(width, height);
    if (this.residentBytes + bytes > this.budgetBytes || this.maps.size >= this.maxMaps) throw new Error('GPU gas prototype budget exceeded');
    if (!gl.getExtension('KHR_parallel_shader_compile')) throw new Error('Asynchronous shader preparation unavailable');
    const start = performance.now();
    const target = new THREE.WebGLRenderTarget(width, height, {
      depthBuffer: false, stencilBuffer: false, type: THREE.UnsignedByteType, format: THREE.RGBAFormat,
      colorSpace: THREE.SRGBColorSpace, wrapS: THREE.RepeatWrapping, wrapT: THREE.ClampToEdgeWrapping,
      magFilter: THREE.LinearFilter, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true
    });
    target.texture.internalFormat = 'SRGB8_ALPHA8';
    target.texture.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    applyGasGpuInputs(this.material, uniforms);
    const stripes = gasGpuStripes(width, height);
    let prepareMs = 0, maxSubmitMs = 0, delivered = false;
    const bind = (action: () => void) => {
      const previous = renderer.getRenderTarget(), face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
      const autoClear = renderer.autoClear;
      try {
        renderer.setRenderTarget(target); renderer.autoClear = false; action();
      } finally {
        renderer.autoClear = autoClear;
        renderer.setRenderTarget(previous, face, level);
      }
    };
    const waitTurn = async (gate: () => boolean = canSubmit) => {
      const since = performance.now();
      for (;;) {
        check();
        if (gate() && compileSubmissionsDrained()) { check(); return; }
        if (performance.now() - since > 15_000) throw new Error('GPU gas submission gate timed out');
        await tick();
      }
    };
    let stage = 'initial gate';
    try {
      // The one-time program preparation draws nothing, so it
      // waits only for its own gate (default: the stripe gate). A live view
      // passes one without the frame permit, so this program compiles in
      // parallel with the scene's own programs instead of after them.
      await waitTurn(this.prepared ? canSubmit : canPrepare);
      if (!this.prepared) {
        stage = 'shader preparation';
        const begin = performance.now();
        let prepare: Promise<void> | undefined;
        const stop = () => this.closed || gl.isContextLost() || !!signal?.aborted || performance.now() - begin > 30_000;
        // Keep paced uploads and sky submissions out
        // only while the GPU process processes this compile SUBMISSION (its
        // fence; see scenePreparation.ts). The parallel link that follows
        // runs off the main thread and must not hold a new scene's uploads
        // (and so its first draw) for the program's whole ~2-3 s compile.
        submitting = true;
        try {
          bind(() => { prepare = prepareSceneAsync(renderer, this.scene, this.camera, stop); });
          while (!stop() && !compileSubmissionsDrained()) await tick();
        } finally { submitting = false; }
        // C-R13 F2: an aborted job (scene replaced, Low) stops waiting at once.
        await prepare;
        check();
        if (performance.now() - begin > 30_000) throw new Error('GPU gas preparation timed out');
        stage = 'shader link validation';
        const program = (renderer.properties.get(this.material) as { currentProgram?: { program?: WebGLProgram } }).currentProgram?.program;
        if (!program || !gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('GPU gas shader failed to link');
        this.prepared = true; prepareMs = performance.now() - begin;
      }
      // Allocate the mip chain with generateMipmaps enabled, but generate it
      // only after the last stripe. Never expose a partially written target.
      for (let i = 0; i < stripes.length; i++) {
        stage = 'stripe ' + i + ' gate';
        await waitTurn();
        // After the last gate and before the first draw: only errors raised
        // from here on count against the bake.
        if (i === 0) clearPriorGlErrors(gl);
        stage = 'stripe ' + i + ' draw/fence';
        const stripe = stripes[i], begin = performance.now();
        target.scissor.set(0, stripe.y, width, stripe.height); target.scissorTest = true;
        submitting = true;
        try {
          bind(() => {
            target.texture.generateMipmaps = i === stripes.length - 1;
            renderer.render(this.scene, this.camera);
          });
          maxSubmitMs = Math.max(maxSubmitMs, performance.now() - begin);
          await drain(gl);
        } finally { submitting = false; }
        check();
        await tick();
      }
      check();
      stage = 'GL validation';
      const error = gl.getError();
      if (error !== gl.NO_ERROR) throw new Error('GPU gas allocation/draw GL error ' + error);
      const result: GasGpuMap = {
        target, texture: target.texture, bytes, stripes: stripes.length, prepareMs, maxSubmitMs,
        milliseconds: performance.now() - start,
        dispose: () => { if (this.maps.delete(result)) target.dispose(); }
      };
      this.maps.add(result); delivered = true;
      return result;
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new Error('GPU gas ' + stage + ': ' + (error instanceof Error ? error.message : String(error)), {cause:error});
    } finally { if (!delivered) target.dispose(); }
  }
  async dispose() {
    if (this.closed) return;
    this.closed = true;
    await this.active?.catch(() => {});
    for (const map of [...this.maps]) map.dispose();
    await new Promise<void>(resolve => this.retirement.teardown(() => {
      this.material.dispose(); this.geometry.dispose(); ownedRenderers.delete(this.renderer); resolve();
    }));
  }
}

/** CPU fallback is injected by the caller (existing worker/cache path in a
 * future integration). Cancellation must not start another bake. */
export async function gasGpuOrCpu<T>(gpu: () => Promise<GasGpuMap>, cpu: () => Promise<T>, signal?: AbortSignal):
  Promise<{ backend: 'gpu'; map: GasGpuMap } | { backend: 'cpu'; map: T; reason: string }> {
  signal?.throwIfAborted();
  try {
    const map = await gpu();
    if (signal?.aborted) { map.dispose(); signal.throwIfAborted(); }
    return { backend: 'gpu', map };
  }
  catch (error) {
    signal?.throwIfAborted();
    const map = await cpu();
    signal?.throwIfAborted();
    return { backend: 'cpu', map, reason: String(error) };
  }
}
