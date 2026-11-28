import type { Mesh, Object3D } from 'three';

/**
 * Keeps a face alive with ARKit blend shapes: natural blinking (with the odd double blink) and small
 * eye saccades. Works on any model whose meshes have `eyeBlinkLeft`/`eyeLook*` morph targets.
 */
export class FaceLife {
  private readonly meshes: Mesh[] = [];
  private t = 0;
  private nextBlink = 1.5;
  private blinkStart = -1;
  private doubleBlink = false;
  private nextSaccade = 0.5;
  private gaze = { x: 0, y: 0 };
  private gazeTarget = { x: 0, y: 0 };

  constructor(root: Object3D) {
    root.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh && m.morphTargetDictionary && 'eyeBlinkLeft' in m.morphTargetDictionary)
        this.meshes.push(m);
    });
  }

  get active(): boolean {
    return this.meshes.length > 0;
  }

  update(dt: number): void {
    if (!this.active) return;
    this.t += dt;

    // Blink: ~0.1 s close, ~0.15 s open, every 2-6 s.
    if (this.t >= this.nextBlink && this.blinkStart < 0) {
      this.blinkStart = this.t;
      this.doubleBlink = Math.random() < 0.12;
    }
    let blink = 0;
    if (this.blinkStart >= 0) {
      const u = this.t - this.blinkStart;
      const one = (x: number): number => (x < 0.1 ? x / 0.1 : x < 0.25 ? 1 - (x - 0.1) / 0.15 : 0);
      blink = Math.max(one(u), this.doubleBlink ? one(u - 0.3) : 0);
      if (u > (this.doubleBlink ? 0.55 : 0.25)) {
        this.blinkStart = -1;
        this.nextBlink = this.t + 2 + Math.random() * 4;
      }
    }

    // Saccades: quick jumps to a nearby point every 0.5-2.5 s, mostly near straight ahead.
    if (this.t >= this.nextSaccade) {
      this.gazeTarget = { x: (Math.random() - 0.5) * 0.5, y: (Math.random() - 0.5) * 0.25 };
      this.nextSaccade = this.t + 0.5 + Math.random() * 2;
    }
    const k = 1 - Math.exp(-dt * 30);
    this.gaze.x += (this.gazeTarget.x - this.gaze.x) * k;
    this.gaze.y += (this.gazeTarget.y - this.gaze.y) * k;
    const { x, y } = this.gaze;
    const right = Math.max(x, 0);
    const left = Math.max(-x, 0);
    const up = Math.max(y, 0);
    const down = Math.max(-y, 0) + blink * 0.1;
    const values: Record<string, number> = {
      eyeBlinkLeft: blink,
      eyeBlinkRight: blink,
      // Looking to the character's right: right eye looks out, left eye looks in.
      eyeLookOutRight: right,
      eyeLookInLeft: right,
      eyeLookOutLeft: left,
      eyeLookInRight: left,
      eyeLookUpLeft: up,
      eyeLookUpRight: up,
      eyeLookDownLeft: down,
      eyeLookDownRight: down,
    };
    for (const m of this.meshes) {
      const dict = m.morphTargetDictionary;
      const inf = m.morphTargetInfluences;
      if (!dict || !inf) continue;
      for (const [name, v] of Object.entries(values)) {
        const i = dict[name];
        if (i !== undefined) inf[i] = v;
      }
    }
  }
}
