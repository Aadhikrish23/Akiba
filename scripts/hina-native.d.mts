// Types for hina-native.mjs, for its test. ESLint skips this file: no tsconfig covers scripts/.
export function parseOptions(
  argv: string[],
  host?: string,
): { platform: string; host: string; explicit: boolean; nativeDir: string | undefined };
export function assertOnlyPlatform(stage: string, platform: string): Promise<void>;
export function findNativePackage(wanted: {
  name: string;
  version: string;
  platform: string;
  candidates: (string | undefined)[];
}): Promise<string>;
export function sqlToLf(dir: string): Promise<void>;
