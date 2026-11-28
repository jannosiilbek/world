# World

A browser 3D world with physically simulated, animated humans. Click a human to select it and drive it
with the keyboard. Every human exposes the same typed **control API**, so a keyboard, an AI agent or a
network peer can drive any of them, and adding a human is one line of config.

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
apps/world            Vite + React app: config/humans.ts (spawn list), HUD, window.world (dev)
   │
libs/world            R3F scene: WorldCanvas (renderer + Physics), Lighting, Terrain (terrainHeight),
   │                  Rocks, Crates, Effects, FollowCamera, ControlSystem, HumanSpawner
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

## Add a human

One line in `apps/world/src/config/humans.ts`:

```ts
{ id: entityId('sam'), position: { x: 4, z: 2 }, defaultController: () => new WanderAiController({ seed: 7 }) },
```

Leave out `defaultController` for a human that stands still until selected. Use `appearance` to give it
another model (any glTF with idle/walk/run clips: set `url`, `clips`, `scale`, `yawOffset`).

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
`defaultController`, or call `ControlRouter.assign(api, controller)`. A network or LLM controller looks
like `WanderAiController`: it reads `getState()` and calls `dispatch`.

## Assets

The files in `apps/world/public/assets` come from the
[three.js examples](https://github.com/mrdoob/three.js/tree/dev/examples): `Soldier.glb` (a Mixamo
character, for development use only), `grasslight-big.jpg`, `hardwood2_diffuse.jpg` and
`spruit_sunrise_1k.hdr` (Poly Haven). Replace the model by changing `SOLDIER` in `config/humans.ts`.

## Workspace

- pnpm workspaces + Nx 24 in TS-solution style: each lib is a source-only package (`@world/<lib>`, its
  `exports` point at `src/index.ts`), wired with TypeScript project references (`pnpm nx sync`).
- Targets are inferred from plugins in `nx.json`: `typecheck` (tsc -b), `build`/`serve` (Vite), `test`
  (Vitest), `lint` (ESLint flat config).
- Strict TypeScript 6: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `verbatimModuleSyntax`, `moduleResolution: bundler`.
