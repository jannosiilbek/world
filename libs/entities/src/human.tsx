import { useCursor } from '@react-three/drei';
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import {
  CapsuleCollider,
  RigidBody,
  useBeforePhysicsStep,
  useRapier,
  type RapierCollider,
  type RapierRigidBody,
} from '@react-three/rapier';
import {
  createControlApi,
  type EntityId,
  type HumanControlApi,
  type HumanRegistry,
  type HumanState,
  type Vec3,
} from '@world/core';
import { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Vector3, type Group, type Mesh } from 'three';
import type { HumanAppearance } from './appearance';
import { HumanModel } from './human-model';
import { HumanMotor, type MotorTuning } from './human-motor';
import type { GroundQuery } from './motion/foot-ik';
import { CHARACTER_COLLISION_GROUPS } from './motion/powered-ragdoll';
import { ProceduralModel } from './motion/procedural-model';
import { PhysicalBody, yawToHeading, type PhysicalHandle } from './motion/physical/physical-body';
import { useMotionSlice } from './motion/slice';

/** Where the physical human's assets are served (set by the app; Vite base path aware). */
export const PHYSICAL_ASSETS: { base: string; terrain?: (x: number, z: number) => number; showCapsules?: boolean } = {
  base: '/assets/physical/',
};
/** The tracker's mocap tops out around 3.6 m/s (CMU jog/run). */
const PHYSICAL_MAX_SPEED = 3.6;
/** Index of the chest in the tracker's body order. */
const PHYSICAL_CHEST = 9;

export const CAPSULE_RADIUS = 0.3;
export const CAPSULE_HALF_HEIGHT = 0.55;
const CAPSULE_CENTER_Y = CAPSULE_RADIUS + CAPSULE_HALF_HEIGHT;
/** Ignore clicks that were really an orbit drag. */
const CLICK_DRAG_TOLERANCE_PX = 4;
const SNAP_DISTANCE = 0.35;
type KinematicCharacterController = ReturnType<
  ReturnType<typeof useRapier>['world']['createCharacterController']
>;

export interface HumanProps {
  readonly id: EntityId;
  /** Feet position at spawn. */
  readonly spawn: Vec3;
  readonly registry: HumanRegistry;
  readonly appearance: HumanAppearance;
  readonly selected?: boolean;
  readonly onSelect?: (id: EntityId) => void;
  readonly tuning?: Partial<MotorTuning>;
  readonly initialYaw?: number;
}

/** A physical, animated human whose only control surface is its HumanControlApi. */
export function Human({
  id,
  spawn,
  registry,
  appearance,
  selected = false,
  onSelect,
  tuning,
  initialYaw = 0,
}: HumanProps) {
  const body = useRef<RapierRigidBody>(null);
  const collider = useRef<RapierCollider>(null);
  const visual = useRef<Group>(null);
  const speed = useRef(0);
  const { world, rapier } = useRapier();
  const slice = useMotionSlice();

  const [motor] = useState(() => new HumanMotor(tuning, initialYaw));
  const physical = useRef<PhysicalHandle | null>(null);
  const [spawnVec] = useState(() => new Vector3(spawn.x, spawn.y, spawn.z));
  const camera = useThree((st) => st.camera);
  useEffect(() => {
    if (slice !== 'physical' || !selected) return;
    const onKey = (e: KeyboardEvent): void => {
      const ph = physical.current;
      if (!ph || e.repeat) return;
      if (e.code === 'KeyF') {
        const d = new Vector3();
        camera.getWorldDirection(d);
        d.y = 0;
        d.normalize().multiplyScalar(450);
        ph.send({ type: 'push', body: PHYSICAL_CHEST, fx: d.x, fy: -d.z, fz: 0, steps: 5 });
      } else if (e.code === 'KeyG') ph.send({ type: 'limp' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [slice, selected, camera]);
  const state = useRef<HumanState>({
    id,
    position: spawn,
    velocity: { x: 0, y: 0, z: 0 },
    yaw: initialYaw,
    grounded: false,
    locomotion: 'idle',
    goal: null,
  });
  const api = useMemo<HumanControlApi>(
    () =>
      createControlApi(
        id,
        (cmd) => motor.apply(cmd),
        () => state.current,
      ),
    [id, motor],
  );
  useEffect(() => registry.register(api), [registry, api]);

  // Created in an effect (not useMemo) so StrictMode's mount/unmount/mount never reuses a freed controller.
  const controllerRef = useRef<KinematicCharacterController | null>(null);
  useEffect(() => {
    const c = world.createCharacterController(0.02);
    c.setUp({ x: 0, y: 1, z: 0 });
    c.enableAutostep(0.35, 0.15, false);
    c.enableSnapToGround(SNAP_DISTANCE);
    c.setMaxSlopeClimbAngle((50 * Math.PI) / 180);
    c.setMinSlopeSlideAngle((35 * Math.PI) / 180);
    c.setApplyImpulsesToDynamicBodies(true);
    c.setCharacterMass(70);
    controllerRef.current = c;
    return () => {
      controllerRef.current = null;
      world.removeCharacterController(c);
    };
  }, [world]);

  /** Downward probe against the physics world (terrain, rocks, crates), ignoring this human's own bodies. */
  const ground = useMemo<GroundQuery | undefined>(() => {
    if (slice === 'baseline') return undefined;
    const ray = new rapier.Ray({ x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 });
    const normal = new Vector3();
    const ownBody = (c: RapierCollider): boolean => {
      const parent = c.parent();
      const data = parent?.userData as { humanId?: EntityId } | undefined;
      return data?.humanId !== id;
    };
    return (x, y, z, maxDistance = 3) => {
      ray.origin = { x, y, z };
      const hit = world.castRayAndGetNormal(ray, maxDistance, true, rapier.QueryFilterFlags.EXCLUDE_SENSORS, undefined, undefined, undefined, ownBody);
      if (!hit) return null;
      normal.set(hit.normal.x, hit.normal.y, hit.normal.z);
      return { y: y - hit.timeOfImpact, normal };
    };
  }, [slice, rapier, world, id]);

  useBeforePhysicsStep((w) => {
    const b = body.current;
    const col = collider.current;
    const controller = controllerRef.current;
    if (!b || !col || !controller) return;
    const dt = w.timestep;
    if (slice === 'physical') {
      // The body is simulated in the worker; the motor only turns commands into intent, and the capsule
      // follows the simulated hips so the rest of the world (camera, AI, selection) sees where it really is.
      const pose = physical.current?.pose();
      const at = pose
        ? { x: pose.hips.x, y: PHYSICAL_ASSETS.terrain?.(pose.hips.x, pose.hips.z) ?? 0, z: pose.hips.z }
        : state.current.position;
      const v = motor.step({ dt, position: at, grounded: true });
      const speed = Math.hypot(v.x, v.z);
      const k = speed > PHYSICAL_MAX_SPEED ? PHYSICAL_MAX_SPEED / speed : 1;
      physical.current?.send({ type: 'intent', vx: v.x * k, vy: -v.z * k, facing: yawToHeading(motor.yaw), jump: v.y > 1 });
      motor.correct({ x: v.x, y: 0, z: v.z }, true);
      b.setNextKinematicTranslation({ x: at.x, y: at.y, z: at.z });
      state.current = {
        id,
        position: at,
        velocity: { x: v.x * k, y: 0, z: v.z * k },
        yaw: pose?.yaw ?? motor.yaw,
        grounded: true,
        locomotion: motor.locomotion(true),
        goal: motor.goal,
      };
      return;
    }
    const p = b.translation();
    const prev = state.current;
    const v = motor.step({ dt, position: p, grounded: prev.grounded });
    // Snapping would glue the feet back down on the take-off step of a jump.
    if (v.y > 0) controller.disableSnapToGround();
    else controller.enableSnapToGround(SNAP_DISTANCE);
    controller.computeColliderMovement(
      col,
      { x: v.x * dt, y: v.y * dt, z: v.z * dt },
      undefined,
      // Own ragdoll parts must not block the capsule.
      slice === 'ragdoll' ? CHARACTER_COLLISION_GROUPS : undefined,
    );
    const m = controller.computedMovement();
    const grounded = controller.computedGrounded();
    b.setNextKinematicTranslation({ x: p.x + m.x, y: p.y + m.y, z: p.z + m.z });
    const actual = { x: m.x / dt, y: m.y / dt, z: m.z / dt };
    motor.correct(actual, grounded);
    speed.current = motor.horizontalSpeed;
    state.current = {
      id,
      position: { x: p.x + m.x, y: p.y + m.y, z: p.z + m.z },
      velocity: actual,
      yaw: motor.yaw,
      grounded,
      locomotion: motor.locomotion(grounded),
      goal: motor.goal,
    };
  });

  const statsAt = useRef(0);
  useFrame((_, dt) => {
    if (visual.current) visual.current.rotation.y = motor.yaw;
    if (slice !== 'physical' || !selected) return;
    statsAt.current -= dt;
    const pose = physical.current?.pose();
    const el = document.getElementById('physical-stats');
    if (!pose || !el || statsAt.current > 0) return;
    statsAt.current = 0.25;
    el.textContent = `Reference: ${pose.clip} · policy ${pose.policyMs.toFixed(1)} ms · physics ${pose.physicsMs.toFixed(1)} ms per 33 ms step · falls ${pose.falls}`;
  });

  const [hovered, setHovered] = useState(false);
  useCursor(hovered && !selected);
  const onClick = (e: ThreeEvent<MouseEvent>): void => {
    if (e.delta > CLICK_DRAG_TOLERANCE_PX) return;
    e.stopPropagation();
    onSelect?.(id);
  };

  return (
    <>
    {slice === 'physical' && (
      <PhysicalBody
        base={PHYSICAL_ASSETS.base}
        terrain={PHYSICAL_ASSETS.terrain}
        spawn={spawnVec}
        yaw={initialYaw}
        handle={(h) => (physical.current = h)}
        skin={{ url: appearance.url }}
        showCapsules={PHYSICAL_ASSETS.showCapsules ?? false}
      />
    )}
    <RigidBody
      ref={body}
      type="kinematicPosition"
      colliders={false}
      position={[spawn.x, spawn.y, spawn.z]}
      enabledRotations={[false, false, false]}
      userData={{ humanId: id }}
    >
      <CapsuleCollider
        ref={collider}
        args={[CAPSULE_HALF_HEIGHT, CAPSULE_RADIUS]}
        {...(slice === 'ragdoll' ? { collisionGroups: CHARACTER_COLLISION_GROUPS } : {})}
        position={[0, CAPSULE_CENTER_Y, 0]}
      />
      <group ref={visual}>
        <Suspense fallback={null}>
          {slice === 'physical' ? null : slice === 'procedural' && ground ? (
            <ProceduralModel appearance={appearance} ground={ground} state={state} initialYaw={initialYaw} seed={seedOf(id)} />
          ) : (
            <HumanModel
              appearance={appearance}
              speedRef={speed}
              walkSpeed={motor.tuning.walkSpeed}
              runSpeed={motor.tuning.runSpeed}
              ground={ground}
              ragdollOwner={slice === 'ragdoll' ? id : undefined}
              selected={selected}
            />
          )}
        </Suspense>
      </group>
      <mesh
        position={[0, CAPSULE_CENTER_Y, 0]}
        onClick={onClick}
        onPointerOver={(e) => (e.stopPropagation(), setHovered(true))}
        onPointerOut={() => setHovered(false)}
      >
        <capsuleGeometry args={[CAPSULE_RADIUS + 0.05, CAPSULE_HALF_HEIGHT * 2, 4, 8]} />
        <meshBasicMaterial colorWrite={false} depthWrite={false} />
      </mesh>
      {selected && <SelectionRing />}
    </RigidBody>
    </>
  );
}

/** Stable per-human integer seed. */
function seedOf(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) % 100000;
}

function SelectionRing() {
  const ring = useRef<Mesh>(null);
  const t = useRef(0);
  useFrame((_, dt) => {
    t.current += dt;
    if (ring.current) ring.current.scale.setScalar(1 + Math.sin(t.current * 4) * 0.05);
  });
  return (
    <mesh ref={ring} rotation-x={-Math.PI / 2} position-y={0.04} renderOrder={1}>
      <ringGeometry args={[0.42, 0.52, 48]} />
      <meshBasicMaterial color="#7cf3ff" transparent opacity={0.85} depthWrite={false} toneMapped={false} />
    </mesh>
  );
}
