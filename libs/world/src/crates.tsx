import { useTexture } from '@react-three/drei';
import { RigidBody } from '@react-three/rapier';
import { SRGBColorSpace } from 'three';
import { terrainHeight } from './terrain';

const SIZE = 0.7;
const SPOTS: readonly [number, number, number][] = [
  [3, 0, -4],
  [3.8, 0, -4.2],
  [3.4, SIZE, -4.1],
  [-4, 0, -2.5],
  [-4.6, 0, -1.6],
  [1.5, 0, 5],
];

/** A few pushable dynamic boxes near spawn. */
export function Crates({ textureUrl }: { readonly textureUrl: string }) {
  const wood = useTexture(textureUrl, (t) => {
    t.colorSpace = SRGBColorSpace;
  });
  return (
    <>
      {SPOTS.map(([x, lift, z], i) => (
        <RigidBody
          key={i}
          colliders="cuboid"
          density={40}
          friction={0.8}
          position={[x, terrainHeight(x, z) + SIZE / 2 + lift + 0.02, z]}
          rotation={[0, i * 0.7, 0]}
        >
          <mesh castShadow receiveShadow>
            <boxGeometry args={[SIZE, SIZE, SIZE]} />
            <meshStandardMaterial map={wood} roughness={0.8} />
          </mesh>
        </RigidBody>
      ))}
    </>
  );
}
