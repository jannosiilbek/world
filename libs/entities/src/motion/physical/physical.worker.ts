/// <reference lib="webworker" />
/* eslint-disable @typescript-eslint/no-non-null-assertion -- dense typed-array math; indices are in range by construction */
import loadMujoco from '@mujoco/mujoco';
import mujocoWasm from '@mujoco/mujoco/mujoco.wasm?url';
import * as ort from 'onnxruntime-web/wasm';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { MotionMatcher, type ClipIndex, type MotionIntent } from './motion-matcher';
import { PhysicalHumanSim, policyInputDims, type TrackerSpec } from './physical-sim';
import { sampleGrid, type FromWorker, type TerrainGrid, type ToWorker } from './protocol';
import { headingOf } from './quat';
import { limitOnSlope } from './slope';

/**
 * Runs the physical human off the main thread: MuJoCo physics at 960 Hz and the tracking policy at 30 Hz,
 * paced to wall-clock time. Posts every body's pose after each control step.
 */
const post = (msg: FromWorker, transfer: Transferable[] = []): void => (self as unknown as Worker).postMessage(msg, transfer);

let sim: PhysicalHumanSim | null = null;
let matcher: MotionMatcher | null = null;
let intent: MotionIntent = { vx: 0, vy: 0, facing: 0, jump: false };
let jumpPending = false;
let push: { body: number; f: [number, number, number]; steps: number } | null = null;
let fallenFor = 0;
let falls = 0;
let limpFor = 0;
let spawn = { x: 0, y: 0, heading: 0 };

/** Swap the flat floor for a heightfield matching the world's terrain. */
function withTerrain(xml: string, t: TerrainGrid): string {
  let lo = Infinity, hi = -Infinity;
  for (const h of t.heights) {
    lo = Math.min(lo, h);
    hi = Math.max(hi, h);
  }
  const elev = Math.max(hi - lo, 0.01);
  const asset = `<asset><hfield name="terrain" nrow="${t.n}" ncol="${t.n}" size="${t.half} ${t.half} ${elev} 1"/></asset>`;
  const floor = /<geom name="floor"[^>]*\/>/;
  if (!floor.test(xml)) throw new Error('model has no floor geom');
  return xml
    .replace(floor, `<geom name="floor" type="hfield" hfield="terrain" pos="0 0 ${lo}"/>`)
    .replace(/<worldbody>/, `${asset}<worldbody>`);
}

async function init(base: string, x: number, y: number, heading: number, terrain?: TerrainGrid): Promise<void> {
  const [mj, xml, spec, index, clips, policyBytes] = await Promise.all([
    loadMujoco({ locateFile: () => mujocoWasm }),
    fetch(base + 'anatomic_soma.xml').then((r) => r.text()),
    fetch(base + 'tracker.json').then((r) => r.json() as Promise<TrackerSpec>),
    fetch(base + 'clips.json').then((r) => r.json() as Promise<ClipIndex>),
    fetch(base + 'clips.bin').then((r) => r.arrayBuffer()),
    fetch(base + 'tracker_int8.onnx').then((r) => r.arrayBuffer()),
  ]);
  ort.env.wasm.wasmPaths = { wasm: ortWasm };
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(policyBytes, { executionProviders: ['wasm'] });
  const dims = policyInputDims(spec);
  const policy = async (feeds: Readonly<Record<string, Float32Array>>): Promise<Float32Array> => {
    const tensors: Record<string, ort.Tensor> = {};
    for (const [k, v] of Object.entries(feeds)) tensors[k] = new ort.Tensor('float32', v, dims[k]);
    const out = await session.run(tensors, ['joint_pos_targets']);
    return out['joint_pos_targets']!.data as Float32Array;
  };
  sim = new PhysicalHumanSim(mj, terrain ? withTerrain(xml, terrain) : xml, spec, policy);
  const s = sim;
  if (terrain) {
    let lo = Infinity, hi = -Infinity;
    for (const h of terrain.heights) {
      lo = Math.min(lo, h);
      hi = Math.max(hi, h);
    }
    const elev = Math.max(hi - lo, 0.01);
    const data = s.model.hfield_data as Float32Array;
    for (let i = 0; i < terrain.heights.length; i++) data[i] = (terrain.heights[i]! - lo) / elev;
    s.groundHeight = (gx, gy) => sampleGrid(terrain, gx, gy);
  }
  const fk = new mj.MjData(s.model);
  // Body positions in the model's T-pose (qpos0), for calibrating a skinned mesh against.
  mj.mj_kinematics(s.model, fk);
  const rest = Array.from((fk.xpos as Float64Array).subarray(0, s.model.nbody * 3));
  const feet = [s.model.body('LeftFoot').id, s.model.body('RightFoot').id];
  matcher = new MotionMatcher(index, new Float32Array(clips), (q, out) => {
    (fk.qpos as Float64Array).set(q);
    mj.mj_kinematics(s.model, fk);
    const xp = fk.xpos as Float64Array;
    for (let i = 0; i < 2; i++) for (let k = 0; k < 3; k++) out[i * 3 + k] = xp[feet[i]! * 3 + k]!;
  });
  matcher.anchorToSim = false;
  if (terrain) matcher.groundAt = (gx, gy) => sampleGrid(terrain, gx, gy);
  matcher.followTime = 0.5;
  matcher.maxDrift = 0.1;
  spawn = { x, y, heading };
  respawn();
  // Render geometry: one entry per geom, in the body's local frame.
  const m = s.model;
  const geoms = [];
  const type = m.geom_type as Int32Array, body = m.geom_bodyid as Int32Array;
  const size = m.geom_size as Float64Array, gpos = m.geom_pos as Float64Array, gquat = m.geom_quat as Float64Array;
  for (let g = 0; g < m.ngeom; g++) {
    if (body[g] === 0) continue;
    geoms.push({
      body: body[g]!,
      type: type[g]!,
      size: [size[g * 3]!, size[g * 3 + 1]!, size[g * 3 + 2]!] as [number, number, number],
      pos: [gpos[g * 3]!, gpos[g * 3 + 1]!, gpos[g * 3 + 2]!] as [number, number, number],
      quat: [gquat[g * 4]!, gquat[g * 4 + 1]!, gquat[g * 4 + 2]!, gquat[g * 4 + 3]!] as [number, number, number, number],
    });
  }
  const names = Array.from({ length: m.nbody }, (_, i) => m.body(i).name);
  post({ type: 'ready', geoms, bodyNames: names, rest });
  void loop();
}

function respawn(): void {
  if (!sim || !matcher) return;
  const idle = matcher.index.clips.find((c) => c.tags.includes('stop'))!;
  matcher.start(idle.name, idle.frames - idle.hold + 2, spawn.x, spawn.y, spawn.heading);
  sim.resetTo(matcher);
  fallenFor = 0;
  limpFor = 0;
}

async function loop(): Promise<void> {
  const s = sim!, mm = matcher!;
  const dt = s.spec.control_dt;
  let next = performance.now();
  let simTime = 0;
  for (;;) {
    const d = s.data;
    const xpos = d.xpos as Float64Array, xquat = d.xquat as Float64Array;
    const root = { x: xpos[3]!, y: xpos[4]!, heading: headingOf(xquat.subarray(4, 8)) };
    const head = s.model.body('Head').id;
    // Head height above the ground under it (the terrain is not flat).
    const headZ = xpos[head * 3 + 2]! - s.groundHeight(xpos[head * 3]!, xpos[head * 3 + 1]!);
    // Fallen: lie there a moment, then get back up where we fell.
    if (headZ < 0.7 && limpFor === 0) fallenFor += dt;
    else fallenFor = 0;
    if (fallenFor > 1.5 || limpFor > 3) {
      if (limpFor === 0) falls++;
      spawn = { ...root };
      respawn();
    }
    if (limpFor > 0) {
      // Motors relaxed: the tracker is skipped and the body collapses under gravity.
      limpFor += dt;
      s.stepLimp();
    } else {
      mm.advance(dt, limitOnSlope({ ...intent, jump: jumpPending }, root.x, root.y, s.groundHeight), root);
      jumpPending = false;
      if (push && push.steps-- > 0) s.setForce(push.body, ...push.f);
      else if (push) {
        s.clearForces();
        push = null;
      }
      await s.control(mm);
    }
    simTime += dt;
    const nb = s.model.nbody;
    const pos = new Float32Array(nb * 3);
    const quat = new Float32Array(nb * 4);
    pos.set(xpos.subarray(0, nb * 3));
    quat.set(xquat.subarray(0, nb * 4));
    post(
      {
        type: 'frame',
        time: simTime,
        pos,
        quat,
        clip: limpFor > 0 ? 'limp' : mm.current,
        policyMs: s.lastPolicyMs,
        physicsMs: s.lastPhysicsMs,
        falls,
      },
      [pos.buffer, quat.buffer],
    );
    next += dt * 1000;
    const wait = next - performance.now();
    if (wait < -250) next = performance.now(); // tab was asleep: don't fast-forward
    await new Promise((r) => setTimeout(r, Math.max(0, wait)));
  }
}

self.onmessage = (e: MessageEvent<ToWorker>): void => {
  const msg = e.data;
  switch (msg.type) {
    case 'init':
      init(msg.base, msg.x, msg.y, msg.heading, msg.terrain).catch((err: unknown) => post({ type: 'error', message: String(err) }));
      break;
    case 'intent':
      intent = { vx: msg.vx, vy: msg.vy, facing: msg.facing, jump: false };
      if (msg.jump) jumpPending = true;
      break;
    case 'push':
      push = { body: msg.body, f: [msg.fx, msg.fy, msg.fz], steps: msg.steps };
      break;
    case 'limp':
      limpFor = 1e-3;
      break;
  }
};
