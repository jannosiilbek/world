import { useTexture } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { RigidBody, TrimeshCollider } from '@react-three/rapier';
import { createRng } from '@world/core';
import { useMemo } from 'react';
import { PlaneGeometry, RepeatWrapping, SRGBColorSpace } from 'three';
import { createNoise2D } from 'simplex-noise';

export const TERRAIN_SIZE = 200;
const SEGMENTS = 200;
/** Radius around the origin that stays flat for spawning. */
const FLAT_RADIUS = 10;
const BLEND_RADIUS = 30;

const noise = createNoise2D(createRng(1337));
const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Ground height (m) at a world position. Deterministic; the single source of truth for placement. */
export function terrainHeight(x: number, z: number): number {
  const hills = noise(x * 0.012, z * 0.012) * 6 + noise(x * 0.03 + 40, z * 0.03) * 2;
  const detail = noise(x * 0.15, z * 0.15) * 0.15;
  return (hills + detail) * smoothstep(FLAT_RADIUS, BLEND_RADIUS, Math.hypot(x, z));
}

export interface TerrainProps {
  readonly grassUrl: string;
}

export function Terrain({ grassUrl }: TerrainProps) {
  const maxAnisotropy = useThree((s) => s.gl.capabilities.getMaxAnisotropy());
  const grass = useTexture(grassUrl, (t) => {
    t.wrapS = t.wrapT = RepeatWrapping;
    t.repeat.set(TERRAIN_SIZE / 4, TERRAIN_SIZE / 4);
    t.colorSpace = SRGBColorSpace;
    t.anisotropy = maxAnisotropy;
  });

  const { geometry, vertices, indices } = useMemo(() => {
    const g = new PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, SEGMENTS, SEGMENTS);
    g.rotateX(-Math.PI / 2);
    const pos = g.attributes['position'];
    if (!pos) throw new Error('PlaneGeometry without positions');
    for (let i = 0; i < pos.count; i++) pos.setY(i, terrainHeight(pos.getX(i), pos.getZ(i)));
    g.computeVertexNormals();
    const index = g.index;
    if (!index) throw new Error('PlaneGeometry without index');
    return {
      geometry: g,
      vertices: new Float32Array(pos.array),
      indices: new Uint32Array(index.array),
    };
  }, []);

  return (
    <RigidBody type="fixed" colliders={false}>
      <TrimeshCollider args={[vertices, indices]} />
      <mesh geometry={geometry} receiveShadow>
        <meshStandardMaterial map={grass} color="#b9c79a" roughness={0.95} />
      </mesh>
    </RigidBody>
  );
}
