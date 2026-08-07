/// <reference types="nativewind/types" />

// TypeScript 6 requires a declaration for side-effect imports of non-code
// files. `app/_layout.tsx` does `import "./global.css"` for NativeWind, which
// otherwise fails with TS2882.
declare module "*.css";
