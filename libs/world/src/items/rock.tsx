import { createRng } from '@world/core';
import { useMemo } from 'react';
import { IcosahedronGeometry } from 'three';
import { createNoise3D } from 'simplex-noise';
import { defineItem, type ItemConfigOf } from './item';

export interface RockProps {
  readonly size: number;
  /** Shape seed; same seed, same rock. */
  readonly seed: number;
  readonly color: string;
}

function rockGeometry(size: number, seed: number): IcosahedronGeometry {
  const noise = createNoise3D(createRng(seed));
  const g = new IcosahedronGeometry(size, 2);
  const pos = g.attributes['position'];
  if (!pos) throw new Error('Icosahedron without positions');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i) / size;
    const y = pos.getY(i) / size;
    const z = pos.getZ(i) / size;
    const f = 1 + 0.28 * noise(x, y, z) + 0.08 * noise(3 * x, 3 * y, 3 * z);
    pos.setXYZ(i, pos.getX(i) * f, pos.getY(i) * f * 0.65, pos.getZ(i) * f);
  }
  g.computeVertexNormals();
  return g;
}

export const rockItem = defineItem({
  type: 'rock',
  defaults: { size: 1, seed: 1, color: '#8a8780' } satisfies RockProps,
  physics: { body: 'fixed', colliders: 'hull' },
  groundOffset: ({ size }) => -size * 0.2, // sink a little so it looks embedded
  footprint: ({ size }) => size * 0.9,
  component: function Rock({ props: { size, seed, color } }) {
    const geometry = useMemo(() => rockGeometry(size, seed), [size, seed]);
    return (
      <mesh geometry={geometry} castShadow receiveShadow>
        <meshStandardMaterial color={color} roughness={0.92} flatShading />
      </mesh>
    );
  },
});

/** Deterministic scatter of rock config entries, kept clear of the spawn area. */
export function scatterRocks({ count = 70, seed = 7 } = {}): ItemConfigOf<typeof rockItem>[] {
  const rng = createRng(seed);
  const out: ItemConfigOf<typeof rockItem>[] = [];
  while (out.length < count) {
    const near = out.length < count / 4;
    const angle = rng() * Math.PI * 2;
    const dist = near ? 9 + rng() * 20 : 15 + rng() * 80;
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist;
    if (Math.abs(x) > 95 || Math.abs(z) > 95) continue;
    out.push({
      type: 'rock',
      id: `rock-${out.length}`,
      transform: { x, z, yaw: rng() * Math.PI * 2 },
      props: { size: 0.35 + rng() ** 2 * 2, seed: Math.floor(rng() * 2 ** 31) },
    });
  }
  return out;
}
