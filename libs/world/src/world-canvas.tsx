import { Canvas, type GLProps } from '@react-three/fiber';
import { Physics } from '@react-three/rapier';
import { Suspense, type ReactNode } from 'react';

export const PHYSICS_TIMESTEP = 1 / 60;

/**
 * The only place the renderer is created. WebGL2 today because pmndrs postprocessing and N8AO are
 * WebGL-only; swap this for an async WebGPURenderer factory once the effect stack supports it.
 */
const RENDERER: GLProps = { antialias: false, powerPreference: 'high-performance', stencil: false };

export interface WorldCanvasProps {
  readonly children: ReactNode;
  readonly debugPhysics?: boolean;
}

export function WorldCanvas({ children, debugPhysics = false }: WorldCanvasProps) {
  return (
    <Canvas
      shadows="percentage" // PCF; soft edges come from shadow.radius
      flat // tone mapping happens in the post stack (AgX)
      dpr={[1, 2]}
      gl={RENDERER}
      camera={{ fov: 50, near: 0.1, far: 500, position: [0, 3, 7] }}
    >
      <Suspense fallback={null}>
        <Physics timeStep={PHYSICS_TIMESTEP} interpolate debug={debugPhysics}>
          {children}
        </Physics>
      </Suspense>
    </Canvas>
  );
}
