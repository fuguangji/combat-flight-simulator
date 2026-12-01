import type { AircraftVisualComponent, AircraftVisualPart } from '../aircraft/builder/modularAircraft';

export interface DuplicatedComponentSubtree {
  components: AircraftVisualComponent[];
  parts: AircraftVisualPart[];
  rootId: string;
}

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const makeUniqueId = (base: string, used: Set<string>): string => {
  const clean = base.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-|-$/g, '') || 'component';
  let id = clean;
  let suffix = 2;
  while (used.has(id)) id = `${clean}-${suffix++}`;
  used.add(id);
  return id;
};

/** Duplicate a non-root component and its complete descendant subtree, including all attached visual parts. */
export function duplicateComponentSubtree(
  components: AircraftVisualComponent[],
  parts: AircraftVisualPart[],
  sourceId: string,
): DuplicatedComponentSubtree {
  const source = components.find((component) => component.id === sourceId);
  if (!source) throw new Error(`找不到組件：${sourceId}`);
  if (!source.parent) throw new Error('根組件不可複製');

  const subtreeIds = new Set<string>([sourceId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const component of components) {
      if (component.parent && subtreeIds.has(component.parent) && !subtreeIds.has(component.id)) {
        subtreeIds.add(component.id);
        changed = true;
      }
    }
  }

  const usedIds = new Set<string>([
    ...components.map((component) => component.id),
    ...parts.map((part) => part.id),
  ]);
  const idMap = new Map<string, string>();
  for (const component of components) {
    if (subtreeIds.has(component.id)) idMap.set(component.id, makeUniqueId(`${component.id}-copy`, usedIds));
  }

  const copiedComponents = components
    .filter((component) => subtreeIds.has(component.id))
    .map((component) => {
      const copy = clone(component);
      copy.id = idMap.get(component.id)!;
      copy.parent = component.id === sourceId ? source.parent : idMap.get(component.parent!)!;
      if (component.id === sourceId) {
        copy.name = `${component.name} 複本`;
        const position = component.position ?? [0, 0, 0];
        copy.position = [position[0] + 0.35, position[1], position[2] + 0.35];
      }
      return copy;
    });

  const copiedParts = parts
    .filter((part) => subtreeIds.has(part.componentId))
    .map((part) => {
      const copy = clone(part);
      copy.id = makeUniqueId(`${part.id}-copy`, usedIds);
      copy.componentId = idMap.get(part.componentId)!;
      copy.name = `${part.name ?? part.id} 複本`;
      return copy;
    });

  return { components: [...components, ...copiedComponents], parts: [...parts, ...copiedParts], rootId: idMap.get(sourceId)! };
}
