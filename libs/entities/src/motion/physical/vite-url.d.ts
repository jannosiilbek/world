/** Vite asset URL imports (`?url`), used by the worker to locate its wasm binaries. */
declare module '*?url' {
  const url: string;
  export default url;
}
