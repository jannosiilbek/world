export interface HumanAppearance {
  /** glTF/GLB with a skinned mesh and idle/walk/run clips. */
  readonly url: string;
  readonly scale: number;
  /** Rotation (rad) that makes the model face +Z. */
  readonly yawOffset: number;
  readonly clips: { readonly idle: string; readonly walk: string; readonly run: string };
  /** Ground speed (m/s) at which each clip plays at 1x without foot sliding. Calibrate per model. */
  readonly walkClipSpeed: number;
  readonly runClipSpeed: number;
}
