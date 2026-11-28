import {
  ControlSystem,
  Effects,
  FollowCamera,
  Lighting,
  Terrain,
  useCameraRig,
  WorldCanvas,
  WorldItems,
} from '@world/world';
import { MotionSliceContext, MotionStyleContext } from '@world/entities';
import { ASSETS } from './config/assets';
import { ITEM_REGISTRY } from './config/items';
import { SCENE } from './config/scene';
import { Hud } from './hud';
import { currentSlice, currentStyle, SliceSwitcher } from './slices';
import { store } from './store';

function Scene() {
  const rig = useCameraRig();
  return (
    <>
      <Lighting rig={rig} environmentUrl={ASSETS.environment} />
      <Terrain grassUrl={ASSETS.grass} />
      <WorldItems registry={ITEM_REGISTRY} items={SCENE} store={store} />
      <ControlSystem store={store} items={SCENE} rig={rig} />
      <FollowCamera store={store} rig={rig} />
      <Effects />
    </>
  );
}

export function App() {
  return (
    <>
      <MotionSliceContext value={currentSlice}>
        <MotionStyleContext value={currentStyle}>
          <WorldCanvas debugPhysics={import.meta.env.DEV && location.search.includes('debug')}>
            <Scene />
          </WorldCanvas>
        </MotionStyleContext>
      </MotionSliceContext>
      <Hud />
      <SliceSwitcher />
    </>
  );
}
