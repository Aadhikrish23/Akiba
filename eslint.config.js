import { createConfig } from '@akiba/config/eslint';

export default [
  // Hand-written types for a build script's test; no tsconfig covers scripts/.
  { ignores: ['scripts/**/*.d.mts'] },
  ...createConfig({ tsconfigRootDir: import.meta.dirname }),
];
