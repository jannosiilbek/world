import { RigidBody } from '@react-three/rapier';
import { createRng } from '@world/core';
import { useMemo } from 'react';
import { IcosahedronGeometry } from 'three';
import { createNoise3D } from 'simplex-noise';
import { terrainHeight } from './terrain';

interface RockSpec {
  readonly key: number;
  readonly position: [number, number, number];
  readonly rotationY: number;
  readonly geometry: IcosahedronGeometry;
}

function makeRock(rng: () => number, size: number): IcosahedronGeometry {
  const noise = createNoise3D(rng);
  const g = new IcosahedronGeometry(size, 2);
  const pos = g.attributes['position'];
  if (!pos) throw new Error('Icosahedron without positions');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const f =
      1 +
      0.28 * noise(x / size, y / size, z / size) +
      0.08 * noise((3 * x) / size, (3 * y) / size, (3 * z) / size);
    pos.setXYZ(i, x * f, y * f * 0.65, z * f);
  }
  g.computeVertexNormals();
  return g;
}

/** Deterministic rock scatter, kept clear of the spawn area. */
export function Rocks({ count = 70, seed = 7 }: { readonly count?: number; readonly seed?: number }) {
  const rocks = useMemo(() => {
    const rng = createRng(seed);
    const out: RockSpec[] = [];
    while (out.length < count) {
      const near = out.length < count / 4;
      const angle = rng() * Math.PI * 2;
      const dist = near ? 9 + rng() * 20 : 15 + rng() * 80;
      const x = Math.cos(angle) * dist;
      const z = Math.sin(angle) * dist;
      if (Math.abs(x) > 95 || Math.abs(z) > 95) continue;
      const size = 0.35 + rng() ** 2 * 2;
      out.push({
        key: out.length,
        position: [x, terrainHeight(x, z) - size * 0.2, z],
        rotationY: rng() * Math.PI * 2,
        geometry: makeRock(rng, size),
      });
    }
    return out;
  }, [count, seed]);

  return (
    <>
      {rocks.map((r) => (
        <RigidBody
          key={r.key}
          type="fixed"
          colliders="hull"
          position={r.position}
          rotation={[0, r.rotationY, 0]}
        >
          <mesh geometry={r.geometry} castShadow receiveShadow>
            <meshStandardMaterial color="#8a8780" roughness={0.92} flatShading />
          </mesh>
        </RigidBody>
      ))}
    </>
  );
}
