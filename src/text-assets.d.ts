declare module '*.txt?raw' {
  const text: string;
  export default text;
}
declare module '*.wasm?module' {
  const module: WebAssembly.Module;
  export default module;
}
