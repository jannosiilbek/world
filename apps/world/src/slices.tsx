import { isMotionSlice, MOTION_SLICES, PROCEDURAL_STYLES, type MotionSlice } from '@world/entities';

/** Which experimental motion pipeline this page runs, from `?slice=`. */
const param = new URLSearchParams(location.search).get('slice');
// Default: motion-capture clips played kinematically + foot IK on the terrain, with a powered ragdoll
// only for reactions (shove, fall). `?slice=physical` is the fully simulated (MuJoCo) experiment.
export const currentSlice: MotionSlice = isMotionSlice(param) ? param : 'ragdoll';
/** The experiment picker and stats only show with `?slice=` or `?debug` in the URL. */
export const showSlicePicker = param !== null || new URLSearchParams(location.search).has('debug');

type Style = (typeof PROCEDURAL_STYLES)[number];
const styleParam = new URLSearchParams(location.search).get('style');
/** Walking style preset for the procedural slice (`?style=`). */
export const currentStyle: Style | undefined = PROCEDURAL_STYLES.find((s) => s === styleParam);

const LABELS: Record<MotionSlice, { title: string; hint: string }> = {
  baseline: { title: 'Baseline', hint: 'Canned idle/walk/run clips blended by speed.' },
  footik: {
    title: 'Foot IK',
    hint: 'Feet planted while in contact, legs reach the real ground, pelvis drops on uneven ground. Try rocks, crates and hills.',
  },
  ragdoll: {
    title: 'Powered ragdoll',
    hint: 'Physics body follows the animation with motors. F shove · G go limp · bump into crates.',
  },
  procedural: {
    title: 'Procedural',
    hint: 'No clips: gait, footsteps and posture computed every frame. Try hills, rocks, crates, jumping.',
  },
  physical: {
    title: 'Physical',
    hint: 'Fully simulated body (MuJoCo, 52 motors) balanced by an RL tracking policy following motion-matched mocap. WASD walk · Shift run · Space jump · F shove · G go limp. Hills are real physics too.',
  },
};

/** Top-right picker that reloads the page with another slice. */
export function SliceSwitcher() {
  const info = LABELS[currentSlice];
  return (
    <nav className="slices" aria-label="Motion experiment">
      <div className="slice-links">
        {MOTION_SLICES.map((s) => (
          <a key={s} href={`?slice=${s}`} aria-current={s === currentSlice ? 'page' : undefined}>
            {LABELS[s].title}
          </a>
        ))}
      </div>
      {currentSlice === 'procedural' && (
        <div className="slice-links">
          {PROCEDURAL_STYLES.map((st) => (
            <a
              key={st}
              href={`?slice=procedural&style=${st}`}
              aria-current={(currentStyle ?? 'default') === st ? 'page' : undefined}
            >
              {st}
            </a>
          ))}
        </div>
      )}
      <div className="slice-hint">{info.hint}</div>
      {currentSlice === 'physical' && <div id="physical-stats" className="slice-hint" />}
    </nav>
  );
}
