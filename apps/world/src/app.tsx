import {
  ControlSystem,
  Crates,
  Effects,
  FollowCamera,
  HumanSpawner,
  Lighting,
  Rocks,
  Terrain,
  useCameraRig,
  WorldCanvas,
} from '@world/world';
import { ASSETS, HUMANS, SOLDIER } from './config/humans';
import { Hud } from './hud';
import { store } from './store';

function Scene() {
  const rig = useCameraRig();
  return (
    <>
      <Lighting rig={rig} environmentUrl={ASSETS.environment} />
      <Terrain grassUrl={ASSETS.grass} />
      <Rocks />
      <Crates textureUrl={ASSETS.crate} />
      <HumanSpawner store={store} spawns={HUMANS} defaultAppearance={SOLDIER} />
      <ControlSystem store={store} spawns={HUMANS} rig={rig} />
      <FollowCamera store={store} rig={rig} />
      <Effects />
    </>
  );
}

export function App() {
  return (
    <>
      <WorldCanvas debugPhysics={import.meta.env.DEV && location.search.includes('debug')}>
        <Scene />
      </WorldCanvas>
      <Hud />
    </>
  );
}
