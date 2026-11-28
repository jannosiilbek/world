# World

A browser 3D world with physically simulated, animated humans. Click a human to select it and drive it
with the keyboard. Every human exposes the same typed **control API**, so a keyboard, an AI agent or a
network peer can drive any of them, and adding a human is one line of config.

Live: https://jannosiilbek.github.io/world/ (deployed from `main` by `.github/workflows/pages.yml`).

```
pnpm install
pnpm nx serve world          # http://localhost:4200   (add ?debug for physics wireframes)
pnpm nx run-many -t lint typecheck test build
```

Controls: click a human · `W A S D` / arrows move (camera-relative) · `Shift` run · `Space` jump ·
drag to orbit · scroll to zoom.

## Architecture

Dependencies only flow downward. Nx enforces it with `layer:*` tags (`@nx/enforce-module-boundaries`).

```
apps/world            Vite + React app: config/items.ts (registry), config/scene.ts (what is where),
   │                  HUD, window.world (dev)
libs/world            R3F scene: WorldCanvas (renderer + Physics), Lighting, Terrain (terrainHeight),
   │                  Effects, FollowCamera, ControlSystem, and the item layer: WorldItemDefinition,
   │                  createItemRegistry, <WorldItems/>, built-in rock / crate / human items
   ├──────────────┬───────────────────────┐
libs/entities     libs/controllers         │
 Human (Rapier     HumanController,        │
 kinematic body +  KeyboardController,     │
 character ctrl),  WanderAiController,     │
 HumanModel,       ControlRouter           │
 HumanMotor (pure)      │       │          │
   │                    │    libs/input ───┘   KeyboardInput (ActionSource), key bindings
   └────────┬───────────┘
        libs/core       (no React) EntityId, Vec3, HumanCommand + isHumanCommand,
                        HumanState, HumanControlApi, HumanRegistry, createWorldStore (zustand)
```

The command flow for one human:

```
keyboard ─┐
AI agent ─┼─► HumanController ─► HumanControlApi.dispatch(cmd) ─► HumanMotor ─► Rapier character controller
network  ─┘   (ControlRouter       (validates untrusted input)     (pure: accel,     (slopes, steps, snapping,
               picks one per human)                                 turn, jump)       pushes crates)
                                     HumanControlApi.getState() ◄── position, velocity, yaw, grounded, locomotion, goal
```

- **Commands** (`libs/core`): `move {direction, gait}`, `moveTo {target, gait, stopDistance?}`, `stop`,
  `jump`, `face {yaw}`. `dispatch` validates with `isHumanCommand`, so it is safe to feed it JSON from an
  LLM or a socket.
- **Input is decoupled**: `libs/input` only knows keys and actions. `KeyboardController` turns actions into
  commands, relative to the camera, and only sends when intent changes.
- **Selection** decides control: `ControlSystem` gives the selected human a `KeyboardController`, and every
  other human the `defaultController` from its spawn (or nothing).
- **Physics**: each human is a kinematic Rapier body (capsule r 0.3, half height 0.55) moved by Rapier's
  `KinematicCharacterController` in `useBeforePhysicsStep` at a fixed 1/60 s, with render interpolation.
- **Animation**: the glTF is cloned with `SkeletonUtils.clone`, so many humans can share one file. Idle, walk
  and run are blended by speed. Walk and run share one normalized phase so the feet stay planted.
  `walkClipSpeed` / `runClipSpeed` in the appearance are the calibration knobs for foot sliding.
- **Rendering**: WebGL2 (pmndrs postprocessing and N8AO are WebGL only). The renderer is only created in
  `libs/world/src/world-canvas.tsx`, so it can be swapped for WebGPU later. Tone mapping (AgX) runs in the
  post stack: N8AO → Bloom → ToneMapping → SMAA → Vignette.

## World items: add anything with one definition and one config line

Everything placed in the world (humans, rocks, crates, and whatever comes next) goes through one mechanism:

- A **definition** (`WorldItemDefinition<TType, TProps>`): its `type`, `defaults` for its props, its
  `physics` (`fixed` / `dynamic` body with auto colliders, or `none` when it handles physics itself, like
  humans), an optional `groundOffset`, and a React `component`.
- The **registry** (`apps/world/src/config/items.ts`): the list of definitions. Each is registered once.
- The **scene** (`apps/world/src/config/scene.ts`): a plain array of `{ type, id, transform, props }`.
  `<WorldItems/>` renders all of it: it puts each item on the terrain (`terrainHeight` + `elevation` +
  `groundOffset`), wraps it in a rigid body, and merges `props` over `defaults`. The array is typed from the
  registry, so an unknown `type` or a prop the item doesn't have is a compile error.

Example: add a lamp post.

```tsx
// libs/world/src/items/lamp.tsx (or anywhere in the app), and export it
export const lampItem = defineItem({
  type: 'lamp',
  defaults: { height: 3, color: '#ffd9a0' },
  physics: { body: 'fixed', colliders: 'hull' },
  component: ({ props: { height, color } }) => (
    <group>
      <mesh position-y={height / 2} castShadow>
        <cylinderGeometry args={[0.06, 0.08, height]} />
        <meshStandardMaterial color="#333" />
      </mesh>
      <pointLight position-y={height} color={color} intensity={4} distance={10} />
    </group>
  ),
});
```

```ts
// config/items.ts: register once
const DEFINITIONS = [rockItem, createCrateItem(ASSETS.crate), createHumanItem(SOLDIER), lampItem] as const;

// config/scene.ts: place it, as often as you like
{ type: 'lamp', id: 'lamp-1', transform: { x: 6, z: 3 }, props: { color: '#a0d8ff' } },
```

Definitions that need asset files take them as arguments (`createCrateItem(url)`, `createHumanItem(appearance)`),
because asset URLs belong to the app (`asset()` in `config/assets.ts` adds Vite's base path). Generated
content is just config too: `scatterRocks({ count, seed })` returns rock entries.

### Add a human

One line in `config/scene.ts`:

```ts
{ type: 'human', id: 'sam', transform: { x: 4, z: 2 }, props: { controller: () => new WanderAiController({ seed: 7 }) } },
```

Leave out `controller` for a human that stands still until selected. Pass `appearance` to give it another
model (any glTF with idle/walk/run clips: set `url`, `clips`, `scale`, `yawOffset`).

## Drive a human from an AI agent or the console

In dev, `window.world` gives you the control API of every human:

```js
world.list(); // ['alex']
const alex = world.get('alex');
alex.moveTo({ x: 10, y: 0, z: -5 }, { gait: 'run' }); // goes there and stops
alex.move({ x: 1, z: 0 }, 'walk');
alex.jump();
alex.stop();
alex.face(Math.PI);
alex.dispatch({ type: 'moveTo', target: { x: 0, y: 0, z: 0 }, gait: 'walk' }); // raw JSON command
alex.getState(); // { position, velocity, yaw, grounded, locomotion, goal }
world.select('alex');
```

In code, write a `HumanController` (`attach`, `detach`, `update(ctx)`) and give it to a spawn as
its `controller` prop, or call `ControlRouter.assign(api, controller)`. A network or LLM controller looks
like `WanderAiController`: it reads `getState()` and calls `dispatch`.

## Assets

The files in `apps/world/public/assets` come from the
[three.js examples](https://github.com/mrdoob/three.js/tree/dev/examples): `Soldier.glb` (a Mixamo
character, for development use only), `grasslight-big.jpg`, `hardwood2_diffuse.jpg` and
`spruit_sunrise_1k.hdr` (Poly Haven). Replace the model by changing `SOLDIER` in `config/assets.ts`.

## Workspace

- pnpm workspaces + Nx 24 in TS-solution style: each lib is a source-only package (`@world/<lib>`, its
  `exports` point at `src/index.ts`), wired with TypeScript project references (`pnpm nx sync`).
- GitHub Pages: `BASE_PATH=/world/ pnpm nx build world` builds for the `/world/` sub-path. CI does this
  on every push to `main`.
- Targets are inferred from plugins in `nx.json`: `typecheck` (tsc -b), `build`/`serve` (Vite), `test`
  (Vitest), `lint` (ESLint flat config).
- Strict TypeScript 6: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `verbatimModuleSyntax`, `moduleResolution: bundler`.

## Agent skills

Checked on 2026-11-28 for skills published by the authors of the libraries used here.

- **Installed: Nx.** Nx publishes official agent skills (nx-workspace, nx-run-tasks, nx-generate,
  link-workspace-packages, nx-plugins, nx-import) and the Nx MCP server through its Claude Code plugin
  (`nrwl/nx-ai-agents-config`). `nx configure-ai-agents --agents claude` set it up in
  `.claude/settings.json`, with the Nx section in `CLAUDE.md`. They are not copied into `.claude/skills`,
  because the plugin already loads them and keeps them up to date.
- **Skipped: three.js, React Three Fiber / drei, Rapier / react-three-rapier, postprocessing, Vite, zustand.**
  None of their repos publishes a `SKILL.md`. Vitest's repo has only an internal typo-checker skill for its own
  contributors.
- **Skipped: community skills** such as `CloudAI-X/threejs-skills` and the various zustand or Vite skill
  repos. They don't come from the library authors, so they don't meet the bar.

## Motion experiments

The live site has a picker (top right) to compare motion pipelines, via `?slice=`:

| Slice | What it does |
|---|---|
| `baseline` | Idle/walk/run clips blended by speed (default). |
| `footik` | Clips + foot locking, two-bone leg IK onto the physics ground, pelvis drop (`libs/entities/src/motion/foot-ik.ts`). |
| `ragdoll` | Foot IK + a powered ragdoll: 14 Rapier bodies track the animation with velocity motors. `F` shove, `G` go limp (`motion/powered-ragdoll.ts`). |
| `procedural` | No clips: [three-procedural-locomotion](https://github.com/PabloMesquida/three-procedural-locomotion) computes gait, footsteps and posture; `&style=tired\|sneaky\|athletic\|heavy` (`motion/procedural-model.tsx`). |
| `physical` | Fully simulated body: [MuJoCo](https://github.com/google-deepmind/mujoco) WASM physics at 960 Hz, driven by the [ProtoMotions](https://github.com/NVlabs/ProtoMotions) anatomical SOMA motion-tracking policy (ONNX, 30 Hz, in a Web Worker) following motion-matched CMU mocap. Feet really carry the body; hills are a MuJoCo heightfield. `Space` jump, `F` shove, `G` go limp (`motion/physical/`). |

Credits: tracker checkpoint from NVIDIA ProtoMotions under the NVIDIA Open Model License; motion data from the [CMU Graphics Lab Motion Capture Database](http://mocap.cs.cmu.edu/) (BVH conversion by cgspeed).
