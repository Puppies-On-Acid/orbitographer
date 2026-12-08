import type { SystemSnapshot, BodyMatch } from './types.ts';
import { textField } from './types.ts';
import { discoveryCriterion, discoveryDetail } from './discoveryCriteria.ts';
import type { DiscoveryGroup } from './discoveryCriteria.ts';
import type { DiscoveryOverrides } from './discoveryPreferences.ts';
import type { DiscoveryEvidence } from './discoveryEvidence.ts';

export interface SystemHighlight {
  key: string;
  title: string;
  detail: string;
  bodyId: number | null;
  bodyName?: string;
  group: DiscoveryGroup;
  facet?: string;
  evidence?: DiscoveryEvidence;
  names?: ReadonlyMap<number, string>;
}

export const DISCOVERY_GROUPS = ['Exploration', 'Interesting Quirks'] as const;

/** Shared view of native indexed matches. System discoveries have no body target. */
export function indexedDiscoveries(
  system: SystemSnapshot, matches: readonly BodyMatch[] = system.discoveryMatches ?? [], overrides: DiscoveryOverrides = {}
): SystemHighlight[] {
  const byId = new Map(system.bodies.filter(body => body.scan.event === 'Scan'
    && (body.kind === 'Star' || body.kind === 'Planet')).map(body => [body.id, body]));
  const names = new Map(system.bodies.map(body => [body.id, body.name || 'Body ' + body.id]));
  const seen = new Set<string>();
  const result: SystemHighlight[] = [];
  for (const match of matches) {
    const criterion = discoveryCriterion(match.facet);
    const body = byId.get(match.bodyId);
    if (!criterion || !body) continue;
    const bodyId = criterion.scope === 'system' ? null : body.id;
    for (const evidence of match.evidence?.length ? match.evidence : [undefined]) {
      const pair = evidence?.pair;
      const key = match.facet + ':' + bodyId + (pair ? ':' + pair.join('/') : '');
      if (seen.has(key)) continue;
      seen.add(key);
      result.push({ key, title: criterion.label, bodyId, group: criterion.group,
        bodyName: bodyId === null ? undefined : body.name || 'Body ' + body.id,
        detail: discoveryDetail(criterion, overrides), facet: match.facet, evidence, names });
    }
  }
  return result;
}

export function bodyDiscoveries(discoveries: readonly SystemHighlight[], bodyId: number | null): SystemHighlight[] {
  return bodyId === null ? [] : discoveries.filter(item => item.bodyId === bodyId);
}

/** Include the existing journal exploration summaries in the system overview. */
export function systemHighlights(system: SystemSnapshot, discoveries = indexedDiscoveries(system)): SystemHighlight[] {
  const result: SystemHighlight[] = [];
  const worlds = system.bodies.filter(body => body.kind === 'Planet' && body.scan.event === 'Scan');
  for (const body of worlds) {
    const add = (title: string, detail: string) => result.push({
      key: title + ':' + body.id, title, detail, bodyId: body.id,
      bodyName: body.name || 'Body ' + body.id, group: 'Exploration'
    });
    const state=(textField(body.scan,'TerraformState')??'').toLowerCase();
    if(state==='terraformable'||state==='candidate for terraforming') {
      add('Terraformable candidate','Recorded terraforming candidate');
    }
    const volcanism=textField(body.scan,'Volcanism');
    if(volcanism && !/^(none|no volcanism)$/i.test(volcanism)){
      add('Recorded volcanism',volcanism);
    }
    const observations=body.scan.OrganicObservations;
    if(Array.isArray(observations) && observations.length){
      add('Organic specimens',observations.length+' recorded observations');
    }
    const fss=body.scan.FSSSignals;
    if(Array.isArray(fss)&&fss.some(signal=>
      signal&&typeof signal==='object'&&
      /biological/i.test(String(signal.Type_Localised??signal.Type??'')))){
      add('Biological signals','Recorded in journal');
    }
  }
  const pairs = new Set<string>();
  for (const item of discoveries) {
    const pair = item.evidence?.pair;
    if (!pair) {
      result.push(item);
      continue;
    }
    const key = item.facet + ':pair:' + pair.join('/');
    if (pairs.has(key)) continue;
    pairs.add(key);
    result.push({ ...item, key, bodyId: pair[0],
      bodyName: pair.map(id => item.names?.get(id) ?? 'Body ' + id).join(' + ') });
  }
  return result;
}
