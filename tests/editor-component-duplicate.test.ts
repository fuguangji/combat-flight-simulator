import { describe, expect, it } from 'vitest';
import { duplicateComponentSubtree } from '../src/editor/componentDuplicate';
import type { AircraftVisualComponent, AircraftVisualPart } from '../src/aircraft/builder/modularAircraft';

const components: AircraftVisualComponent[] = [
  { id: 'aircraft-root', name: '飛機本體' },
  { id: 'wing', name: '機翼', parent: 'aircraft-root', position: [0, 0, 1] },
  { id: 'wing-flap', name: '襟翼', parent: 'wing', animation: { channel: 'flaps', axis: 'z', min: 0, max: 0.4 } },
  { id: 'tail', name: '尾翼', parent: 'aircraft-root' },
];
const parts: AircraftVisualPart[] = [
  { id: 'wing-surface', componentId: 'wing', shape: 'box', name: '翼面', width: 2 },
  { id: 'flap-surface', componentId: 'wing-flap', shape: 'box', name: '襟翼面', width: 1 },
  { id: 'tail-surface', componentId: 'tail', shape: 'box', name: '尾翼面' },
];

describe('component subtree duplication', () => {
  it('duplicates descendants and parts with remapped IDs and preserved animation', () => {
    const result = duplicateComponentSubtree(components, parts, 'wing');
    expect(result.components).toHaveLength(6);
    expect(result.parts).toHaveLength(5);
    const copiedRoot = result.components.find((component) => component.id === result.rootId)!;
    const copiedFlap = result.components.find((component) => component.parent === copiedRoot.id)!;
    expect(copiedRoot.parent).toBe('aircraft-root');
    expect(copiedRoot.name).toBe('機翼 複本');
    expect(copiedRoot.position).toEqual([0.35, 0, 1.35]);
    expect(copiedFlap.animation).toEqual(components[2].animation);
    expect(copiedFlap.id).not.toBe('wing-flap');
    const copiedWingPart = result.parts.find((part) => part.componentId === copiedRoot.id)!;
    const copiedFlapPart = result.parts.find((part) => part.componentId === copiedFlap.id)!;
    expect(copiedWingPart.id).not.toBe('wing-surface');
    expect(copiedFlapPart.id).not.toBe('flap-surface');
    expect(new Set([...result.components.map((item) => item.id), ...result.parts.map((item) => item.id)]).size).toBe(11);
    expect(components).toHaveLength(4);
    expect(parts).toHaveLength(3);
  });

  it('rejects root and missing components', () => {
    expect(() => duplicateComponentSubtree(components, parts, 'aircraft-root')).toThrow('根組件不可複製');
    expect(() => duplicateComponentSubtree(components, parts, 'missing')).toThrow('找不到組件');
  });
});
