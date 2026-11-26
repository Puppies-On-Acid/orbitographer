import type { SystemSnapshot, BodyRecord } from './types.ts';
import { numberField, textField } from './types.ts';

export interface SystemHighlight {
  key: string;
  title: string;
  detail: string;
  bodyId: number;
  group: 'Records' | 'Exploration';
}

function recorded(body: BodyRecord): boolean {
  return body.scan.event === 'Scan' && (body.kind === 'Star' || body.kind === 'Planet');
}
function immediatePlanetHost(body: BodyRecord): number | null {
  const parents = body.scan.Parents;
  if (!Array.isArray(parents)) return null;
  for (const entry of parents) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const pairs = Object.entries(entry);
    if (pairs.length !== 1) return null;
    const [kind,id] = pairs[0];
    if (kind === 'Null') continue;
    return kind === 'Planet' && Number.isSafeInteger(id) && id !== body.id ? id as number : null;
  }
  return null;
}
const nameOrId = (body: BodyRecord) => body.name || 'Body ' + body.id;

/** One system, computed only when system data changes (never every frame).
 * No unscanned body may become a record holder or a false negative.
 */
export function systemHighlights(system: SystemSnapshot): SystemHighlight[] {
  const bodies = system.bodies.filter(recorded);
  const result: SystemHighlight[] = [];
  const add = (title: string, body: BodyRecord, detail: string, group: SystemHighlight['group']) =>
    result.push({ key:title+':'+body.id, title, bodyId:body.id, detail:nameOrId(body)+' · '+detail,group });
  const worlds = bodies.filter(b=>b.kind==='Planet');
  const stars = bodies.filter(b=>b.kind==='Star');
  function extreme(key: string,label: string,group: readonly BodyRecord[], highest: boolean, unit: string) {
    const candidates = group.map(body=>({body,v:numberField(body.scan,key)}))
      .filter((row):row is {body:BodyRecord;v:number}=>row.v!==null && Number.isFinite(row.v) && row.v>0);
    candidates.sort((a,b)=>highest?b.v-a.v:a.v-b.v);
    if(candidates.length<2 || candidates[0].v===candidates[1].v) return;
    add(label,candidates[0].body,candidates[0].v.toLocaleString('en-US',{maximumFractionDigits:2})+' '+unit+' (among '+candidates.length+' recorded)', 'Records');
  }
  extreme('SurfaceTemperature','Hottest recorded world',worlds,true,'K');
  extreme('SurfaceTemperature','Coldest recorded world',worlds,false,'K');
  extreme('Radius','Largest recorded world',worlds,true,'m radius');
  extreme('SurfaceGravity','Highest recorded surface gravity',worlds,true,'m/s²');
  extreme('SurfacePressure','Highest recorded atmospheric pressure',worlds,true,'Pa');
  extreme('StellarMass','Most massive recorded star',stars,true,'solar masses');

  const moons = new Map<number,Set<number>>();
  for(const world of worlds){
    const parent = immediatePlanetHost(world);
    if(parent===null)continue;
    const set=moons.get(parent)??new Set<number>();
    set.add(world.id);
    moons.set(parent,set);
  }
  const knownHosts = [...moons].map(([id,children])=>({
    body:worlds.find(b=>b.id===id),count:children.size
  })).filter((x):x is {body:BodyRecord;count:number}=>!!x.body)
    .sort((a,b)=>b.count-a.count||a.body.id-b.body.id);
  if(knownHosts.length && knownHosts[0].count>0) {
    add('Most recorded moons',knownHosts[0].body,
      knownHosts[0].count+' scanned moons (journal coverage may be incomplete)', 'Records');
  }

  for(const body of worlds){
    const state=(textField(body.scan,'TerraformState')??'').toLowerCase();
    if(state==='terraformable'||state==='candidate for terraforming') {
      add('Terraformable candidate',body,'journal-confirmed', 'Exploration');
    }
    const volcanism=textField(body.scan,'Volcanism');
    if(volcanism && !/^(none|no volcanism)$/i.test(volcanism)){
      add('Recorded volcanism',body,volcanism,'Exploration');
    }
    const observations=body.scan.OrganicObservations;
    if(Array.isArray(observations) && observations.length){
      add('Organic specimens',body,observations.length+' recorded observations','Exploration');
    }
    const fss=body.scan.FSSSignals;
    if(Array.isArray(fss)&&fss.some(signal=>
      signal&&typeof signal==='object'&&
      /biological/i.test(String(signal.Type_Localised??signal.Type??'')))){
      add('Biological signals',body,'recorded in journal','Exploration');
    }
  }
  return result;
}
