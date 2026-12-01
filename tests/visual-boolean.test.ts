import { describe, expect, it } from 'vitest';
import { evaluateVisualBoolean } from '../src/aircraft/builder/visualBoolean';
import type { AircraftVisualPart } from '../src/aircraft/builder/modularAircraft';

const box = (id: string, position: [number, number, number], width = 2): AircraftVisualPart => ({
  id, componentId: 'root', name: id, shape: 'box', width, height: 2, depth: 2,
  position, color: '#8795a8',
});

function asMesh(id: string, geometry: import('three').BufferGeometry): AircraftVisualPart {
  const position = geometry.getAttribute('position');
  return {
    id, componentId: 'root', name: id, shape: 'mesh',
    meshVertices: Array.from(position.array),
    meshIndices: Array.from(geometry.index!.array),
    position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1],
  };
}

describe('appearance editor Boolean geometry', () => {
  it('subtracts primitives and allows the result to be subtracted again', () => {
    const first = evaluateVisualBoolean(box('a', [0, 0, 0]), box('b', [0.6, 0, 0]), 'subtract');
    try {
      expect(first.getAttribute('position').count).toBeGreaterThan(3);
      expect(first.index?.count).toBeGreaterThan(3);
      const chained = evaluateVisualBoolean(asMesh('first-cut', first), box('c', [-0.75, 0, 0], 0.22), 'subtract');
      try {
        expect(chained.getAttribute('position').count).toBeGreaterThan(3);
        expect(chained.index?.count).toBeGreaterThan(3);
      } finally {
        chained.dispose();
      }
    } finally {
      first.dispose();
    }
  });

  it('clears primitive material groups before evaluation', () => {
    const result = evaluateVisualBoolean(box('a', [0, 0, 0]), box('b', [0.4, 0, 0]), 'intersect');
    try {
      expect(result.groups).toHaveLength(0);
      expect(result.getAttribute('position').count).toBeGreaterThan(3);
    } finally {
      result.dispose();
    }
  });
});
