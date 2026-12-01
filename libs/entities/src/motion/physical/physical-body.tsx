/* eslint-disable @typescript-eslint/no-non-null-assertion -- dense typed-array math; indices are in range by construction */
import { useFrame } from '@react-three/fiber';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { type Group, Quaternion, Vector3 } from 'three';
import { PhysicalSkin, type SimPose } from './physical-skin';
import type { FromWorker, GeomInfo, TerrainGrid, ToWorker } from './protocol';

/** MuJoCo (Z up) to three (Y up): rotate -90° about X, so (x, y, z) -> (x, z, -y). */
export const mjToThree = (x: number, y: number, z: number, out = new Vector3()): Vector3 => out.set(x, z, -y);
/** three yaw (model faces +Z at 0) to MuJoCo heading (CCW from +X). */
export const yawToHeading = (yaw: number): number => yaw - Math.PI / 2;
export const headingToYaw = (heading: number): number => heading + Math.PI / 2;

export interface PhysicalPose {
  /** Hips position, three world frame. */
  readonly hips: Vector3;
  /** Hips heading in three yaw convention. */
  readonly yaw: number;
  readonly clip: string;
  readonly policyMs: number;
  readonly physicsMs: number;
  readonly falls: number;
}

export interface PhysicalHandle {
  send(msg: ToWorker): void;
  /** Latest simulated pose (null until the worker is ready). */
  pose(): PhysicalPose | null;
}

interface Frame {
  pos: Float32Array;
  quat: Float32Array;
  at: number;
}

const CONTROL_MS = 1000 / 30;
const _q0 = new Quaternion();
const _q1 = new Quaternion();
const _p = new Vector3();

/**
 * Renders the MuJoCo-simulated human and owns its worker. Pose arrives at 30 Hz and is interpolated per frame.
 * Bodies live under one group rotated into three's Y-up frame, so MuJoCo coordinates are used unchanged.
 */
export function PhysicalBody({
  base,
  spawn,
  yaw,
  handle,
  color = '#c99a7d',
  terrain,
  skin,
  showCapsules = false,
}: {
  readonly base: string;
  /** Feet position at spawn, three world frame. */
  readonly spawn: Vector3;
  readonly yaw: number;
  readonly handle: (h: PhysicalHandle) => void;
  readonly color?: string;
  /** World ground height (three frame: y at x, z); becomes the simulation's heightfield. */
  readonly terrain?: ((x: number, z: number) => number) | undefined;
  /** Skinned human (Mixamo bone names) driven by the simulation; without it the simulation bodies are drawn. */
  readonly skin?: { readonly url: string; readonly tposeClip?: string } | undefined;
  /** Draw the simulation's collision bodies too (debug). */
  readonly showCapsules?: boolean;
}) {
  const [geoms, setGeoms] = useState<readonly GeomInfo[] | null>(null);
  const [nbody, setNbody] = useState(0);
  const [rig, setRig] = useState<{ names: readonly string[]; rest: readonly number[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bodies = useRef<(Group | null)[]>([]);
  const frames = useRef<{ prev: Frame | null; cur: Frame | null; clip: string; policyMs: number; physicsMs: number; falls: number }>({
    prev: null,
    cur: null,
    clip: '',
    policyMs: 0,
    physicsMs: 0,
    falls: 0,
  });
  const hips = useMemo(() => new Vector3(), []);

  useEffect(() => {
    const worker = new Worker(new URL('./physical.worker.ts', import.meta.url), { type: 'module' });
    const send = (msg: ToWorker): void => worker.postMessage(msg);
    worker.onmessage = (e: MessageEvent<FromWorker>): void => {
      const msg = e.data;
      if (msg.type === 'ready') {
        setNbody(msg.bodyNames.length);
        setRig({ names: msg.bodyNames, rest: msg.rest });
        setGeoms(msg.geoms);
      } else if (msg.type === 'frame') {
        const f = frames.current;
        f.prev = f.cur;
        f.cur = { pos: msg.pos, quat: msg.quat, at: performance.now() };
        f.clip = msg.clip;
        f.policyMs = msg.policyMs;
        f.physicsMs = msg.physicsMs;
        f.falls = msg.falls;
      } else if (msg.type === 'error') {
        setError(msg.message);
      }
    };
    send({ type: 'init', base, x: spawn.x, y: -spawn.z, heading: yawToHeading(yaw), terrain: terrain && gridOf(terrain) });
    handle({
      send,
      pose: () => {
        const f = frames.current;
        if (!f.cur) return null;
        const p = f.cur.pos, q = f.cur.quat;
        mjToThree(p[3]!, p[4]!, p[5]!, hips);
        const [w, x, y, z] = [q[4]!, q[5]!, q[6]!, q[7]!];
        const heading = Math.atan2(2 * (x * y + w * z), 1 - 2 * (y * y + z * z));
        return { hips, yaw: headingToYaw(heading), clip: f.clip, policyMs: f.policyMs, physicsMs: f.physicsMs, falls: f.falls };
      },
    });
    return () => worker.terminate();
    // The worker lives as long as this body; spawn is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base]);

  useFrame(() => {
    if (skin && !showCapsules) return;
    const { prev, cur } = frames.current;
    if (!cur) return;
    const a = prev ? Math.min(1, (performance.now() - cur.at) / CONTROL_MS) : 1;
    for (let b = 1; b < nbody; b++) {
      const g = bodies.current[b];
      if (!g) continue;
      const c = cur;
      const p = prev ?? cur;
      _p.set(c.pos[b * 3]!, c.pos[b * 3 + 1]!, c.pos[b * 3 + 2]!);
      g.position.set(p.pos[b * 3]!, p.pos[b * 3 + 1]!, p.pos[b * 3 + 2]!).lerp(_p, a);
      _q0.set(p.quat[b * 4 + 1]!, p.quat[b * 4 + 2]!, p.quat[b * 4 + 3]!, p.quat[b * 4]!);
      _q1.set(c.quat[b * 4 + 1]!, c.quat[b * 4 + 2]!, c.quat[b * 4 + 3]!, c.quat[b * 4]!);
      g.quaternion.copy(_q0).slerp(_q1, a);
    }
  });

  /** Current pose, interpolated between the last two control steps (MuJoCo frame). */
  const simPose = (out: SimPose): boolean => {
    const { prev, cur } = frames.current;
    if (!cur) return false;
    const p = prev ?? cur;
    const a = prev ? Math.min(1, (performance.now() - cur.at) / CONTROL_MS) : 1;
    for (let i = 0; i < cur.pos.length; i++) out.pos[i] = p.pos[i]! + (cur.pos[i]! - p.pos[i]!) * a;
    for (let b = 0; b < cur.quat.length / 4; b++) {
      _q0.set(p.quat[b * 4 + 1]!, p.quat[b * 4 + 2]!, p.quat[b * 4 + 3]!, p.quat[b * 4]!);
      _q1.set(cur.quat[b * 4 + 1]!, cur.quat[b * 4 + 2]!, cur.quat[b * 4 + 3]!, cur.quat[b * 4]!);
      _q0.slerp(_q1, a);
      out.quat[b * 4] = _q0.w;
      out.quat[b * 4 + 1] = _q0.x;
      out.quat[b * 4 + 2] = _q0.y;
      out.quat[b * 4 + 3] = _q0.z;
    }
    return true;
  };

  if (error) console.error('Physical human failed:', error);
  if (!geoms || !rig) return null;
  const skinned = skin && (
    <Suspense fallback={null}>
      <PhysicalSkin url={skin.url} tposeClip={skin.tposeClip ?? 'TPose'} bodyNames={rig.names} rest={rig.rest} pose={simPose} />
    </Suspense>
  );
  if (skin && !showCapsules) return skinned;
  const byBody = new Map<number, GeomInfo[]>();
  for (const g of geoms) byBody.set(g.body, [...(byBody.get(g.body) ?? []), g]);
  return (
    <>
    {skinned}
    <group rotation-x={-Math.PI / 2}>
      {Array.from({ length: nbody }, (_, b) =>
        b === 0 ? null : (
          <group key={b} ref={(el) => void (bodies.current[b] = el)}>
            {(byBody.get(b) ?? []).map((g, i) => (
              <GeomMesh key={i} geom={g} color={color} />
            ))}
          </group>
        ),
      )}
    </group>
    </>
  );
}

/** Sample the world's ground into a MuJoCo-frame grid (y_mj = -z_three). */
function gridOf(height: (x: number, z: number) => number, half = 100, n = 401): TerrainGrid {
  const heights = new Float32Array(n * n);
  const step = (2 * half) / (n - 1);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < n; j++) heights[i * n + j] = height(-half + j * step, -(-half + i * step));
  return { half, n, heights };
}

const Z_TO_Y = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2);

function GeomMesh({ geom, color }: { readonly geom: GeomInfo; readonly color: string }) {
  const [sx, sy, sz] = geom.size;
  const quat = useMemo(() => {
    const q = new Quaternion(geom.quat[1], geom.quat[2], geom.quat[3], geom.quat[0]);
    // three's capsule/cylinder run along Y; MuJoCo's along Z.
    return geom.type === 3 || geom.type === 5 ? q.multiply(Z_TO_Y) : q;
  }, [geom]);
  return (
    <mesh position={geom.pos as [number, number, number]} quaternion={quat} castShadow receiveShadow>
      {geom.type === 2 && <sphereGeometry args={[sx, 16, 12]} />}
      {geom.type === 3 && <capsuleGeometry args={[sx, sy * 2, 6, 12]} />}
      {geom.type === 5 && <cylinderGeometry args={[sx, sx, sy * 2, 12]} />}
      {geom.type === 6 && <boxGeometry args={[sx * 2, sy * 2, sz * 2]} />}
      {geom.type === 4 && <sphereGeometry args={[1, 16, 12]} />}
      <meshStandardMaterial color={color} roughness={0.7} />
    </mesh>
  );
}
