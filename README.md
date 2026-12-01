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

## The human: Anny

The default human is a realistic adult built from [naver/anny](https://github.com/naver/anny), a
parametric body model, and exported to `apps/world/public/assets/models/anny/anny.glb` by
`tools/anny-export/export.py`. `?human=soldier` switches back to the three.js Soldier.

- **Body:** `Anny(rig="mixamo", topology="anny")`, an adult male phenotype (`PHENOTYPE` in the script),
  1.81 m. The skin uses the 52 Mixamo bone names, plus the `HeadTop_End` / `*Toe_End` leaf bones.
- **Bind pose:** a T-pose (arms horizontal), re-posed from Anny's A-pose with linear blend skinning.
  A `TPose` clip is included for retargeting tools.
- **Skeleton list:** `libs/entities/src/anny/anny-bones.ts` (generated). It has the bone names, parent
  indices, rest joint positions, the model height, and the measured no-foot-slide speeds of the
  Walk / Run clips (`ANNY_CLIP_SPEEDS`, used by the appearance).
- **Clips:** real motion capture, retargeted onto the Mixamo rig by `tools/anny-export/mocap.py`:
  - Walk (1.46 m/s) is from CMU subject 16 trial 47, and Run (4.6 m/s) from trial 46.
  - Idle is 8 s of standing from 100STYLE "Neutral".
  - Each clip is a seamless loop: the straightest gait cycles whose start and end poses match best are
    cut, every frame is turned to face forward, root drift is removed and the loop error is spread
    over the clip.
  - The head is levelled, so he looks ahead instead of at the floor.
  - Walk/Run speeds are measured, so the feet don't slide (`ANNY_CLIP_SPEEDS`).
  - TPose comes from the Soldier.
- **Face:** 18 ARKit blend shapes (blinks, eye looks, squint, brows, smile, jaw) are exported from
  Anny's facial actions as glTF morph targets. `FaceLife` (`libs/entities/src/motion/face-life.ts`)
  blinks every 2–6 s, sometimes twice, and makes small eye saccades.
- **Looks:** these are MakeHuman system assets (CC0), fitted with their `.mhclo` proxies onto the full
  hm08 base mesh and skinned from Anny's weights:
  - skin: `young_caucasian_male`
  - high-poly brown eyes
  - `eyebrow001`, `eyelashes01`
  - `short02` hair
  - `male_casualsuit06` (t-shirt, jeans)
  - `shoes05`

  Body faces under the clothes are removed. Skin and cotton use `KHR_materials_sheen`.

Regenerate (Python 3.12 via [uv](https://docs.astral.sh/uv/)):

```
cd tools/anny-export
# + mocap: .cache/cmu/16_46.bvh, 16_47.bvh (github.com/una-dinosauria/cmu-mocap, data/016) and
#   .cache/100style/Neutral_ID.bvh (100STYLE download table)
mkdir -p .cache && curl -L -o .cache/mh.zip \
  https://mirror1.makehuman.net/asset_packs/makehuman_system_assets/makehuman_system_assets_cc0.zip
unzip -q .cache/mh.zip -d .cache/mh
uv run python export.py   # writes anny.glb and anny-bones.ts
```

Licenses:

- Anny code: Apache-2.0. Anny's model data comes from MakeHuman and is CC0. The `smplx` topology is
  not used, because it is non-commercial.
- MakeHuman system assets (skin, eyes, brows, lashes, hair, clothes, shoes): CC0 1.0, released by
  Data Collection AB / the MakeHuman team in 2020. See the header of each `.mhclo` / `.mhmat` file.
- Motion capture:
  - [CMU Graphics Lab Motion Capture Database](http://mocap.cs.cmu.edu/) (BVH from
    una-dinosauria/cmu-mocap). It is free to use, including in commercial products; the data itself
    can't be resold.
  - [100STYLE](https://www.ianxmason.com/100style/) by Mason, Starke and Komura, CC BY 4.0.
- T-shirt: the MakeHuman logo is inpainted out of the texture at export.

## Motion experiments

Open the page with `?slice=<name>` to compare motion pipelines (the picker then shows top right). Without it the human runs `ragdoll`: mocap clips played kinematically, with foot IK and a powered ragdoll used only for reactions. `physical` is the fully simulated experiment.

| Slice        | What it does                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baseline`   | Idle/walk/run clips blended by speed.                                                                                                                                                                                                                                                                                                                                                                   |
| `footik`     | Clips + foot locking, two-bone leg IK onto the physics ground, pelvis drop (`libs/entities/src/motion/foot-ik.ts`).                                                                                                                                                                                                                                                                                     |
| `ragdoll`    | Foot IK + a powered ragdoll: 14 Rapier bodies track the animation with velocity motors. `F` shove, `G` go limp (`motion/powered-ragdoll.ts`). **Default.**                                                                                                                                                                                                                                              |
| `procedural` | No clips: [three-procedural-locomotion](https://github.com/PabloMesquida/three-procedural-locomotion) computes gait, footsteps and posture; `&style=tired\|sneaky\|athletic\|heavy` (`motion/procedural-model.tsx`).                                                                                                                                                                                    |
| `physical`   | Fully simulated body: [MuJoCo](https://github.com/google-deepmind/mujoco) WASM physics at 960 Hz, driven by the [ProtoMotions](https://github.com/NVlabs/ProtoMotions) anatomical SOMA motion-tracking policy (ONNX, 30 Hz, in a Web Worker) following motion-matched CMU mocap. Feet really carry the body; hills are a MuJoCo heightfield. `Space` jump, `F` shove, `G` go limp (`motion/physical/`). |

Credits: tracker checkpoint from NVIDIA ProtoMotions under the NVIDIA Open Model License; motion data from the [CMU Graphics Lab Motion Capture Database](http://mocap.cs.cmu.edu/) (BVH conversion by cgspeed).
