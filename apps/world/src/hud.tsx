import { useStore } from 'zustand';
import { store } from './store';

export function Hud() {
  const selectedId = useStore(store, (s) => s.selectedId);
  const kind = useStore(store, (s) => (s.selectedId ? s.controllerKinds.get(s.selectedId) : undefined));
  return (
    <div className="hud" aria-live="polite">
      {selectedId ? (
        <div>
          Selected <strong>{selectedId}</strong> <span className="muted">· {kind ?? 'no controller'}</span>
        </div>
      ) : (
        <div>Click a human to take control</div>
      )}
      <div className="muted">
        <kbd>W</kbd>
        <kbd>A</kbd>
        <kbd>S</kbd>
        <kbd>D</kbd> / arrows move · <kbd>Shift</kbd> run · <kbd>Space</kbd> jump · <kbd>F</kbd> shove ·{' '}
        <kbd>G</kbd> go limp · drag to orbit · scroll to zoom
      </div>
    </div>
  );
}
