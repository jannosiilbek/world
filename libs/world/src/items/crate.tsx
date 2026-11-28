import { useTexture } from '@react-three/drei';
import { SRGBColorSpace } from 'three';
import { defineItem } from './item';

export interface CrateProps {
  readonly size: number;
}

/** A pushable wooden box. Takes its texture URL because asset paths belong to the app. */
export const createCrateItem = (textureUrl: string) =>
  defineItem({
    type: 'crate',
    defaults: { size: 0.7 } satisfies CrateProps,
    physics: { body: 'dynamic', colliders: 'cuboid', density: 40, friction: 0.8 },
    groundOffset: ({ size }) => size / 2 + 0.02,
    component: function Crate({ props: { size } }) {
      const wood = useTexture(textureUrl, (t) => {
        t.colorSpace = SRGBColorSpace;
      });
      return (
        <mesh castShadow receiveShadow>
          <boxGeometry args={[size, size, size]} />
          <meshStandardMaterial map={wood} roughness={0.8} />
        </mesh>
      );
    },
  });
