import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

export function esbuildPlatformBinary(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): { pkg: string; subpath: string } | undefined {
  if (platform === "win32") {
    if (arch === "x64" || arch === "arm64" || arch === "ia32") {
      return { pkg: `@esbuild/win32-${arch}`, subpath: "esbuild.exe" };
    }
    return undefined;
  }
  if (platform === "darwin" && (arch === "arm64" || arch === "x64")) {
    return { pkg: `@esbuild/darwin-${arch}`, subpath: "bin/esbuild" };
  }
  if (platform === "linux") {
    return { pkg: `@esbuild/linux-${arch}`, subpath: "bin/esbuild" };
  }
  return undefined;
}

export function unpackAsarPath(filePath: string): string {
  return filePath.replace(/([\\/])([^\\/]+\.asar)(?=[\\/])/i, "$1$2.unpacked");
}

export function resolveUnpackedEsbuildBinary(options?: {
  fromFile?: string;
  envPath?: string;
  resourcesPath?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  exists?: (filePath: string) => boolean;
  resolve?: (spec: string) => string;
}): string | undefined {
  const exists = options?.exists ?? fs.existsSync;
  const envPath = options?.envPath ?? process.env.ESBUILD_BINARY_PATH;
  if (envPath) {
    const unpackedEnv = unpackAsarPath(envPath);
    if (unpackedEnv !== envPath && exists(unpackedEnv)) return unpackedEnv;
    return undefined;
  }
  const target = esbuildPlatformBinary(options?.platform, options?.arch);
  if (!target) return undefined;
  const resolveSpec =
    options?.resolve ??
    createRequire(
      options?.fromFile ??
        (typeof __filename === "string"
          ? __filename
          : path.join(process.cwd(), "package.json")),
    ).resolve;
  try {
    const resolved = resolveSpec(`${target.pkg}/${target.subpath}`);
    const unpacked = unpackAsarPath(resolved);
    if (unpacked !== resolved && exists(unpacked)) return unpacked;
  } catch {
    // Fall back to resourcesPath below when running in a packaged app.
  }
  const resourcesPath =
    options?.resourcesPath ??
    (typeof process.resourcesPath === "string"
      ? process.resourcesPath
      : undefined);
  if (resourcesPath) {
    const candidate = path.join(
      resourcesPath,
      "app.asar.unpacked",
      "node_modules",
      target.pkg,
      target.subpath,
    );
    if (exists(candidate)) return candidate;
  }
  return undefined;
}

export function ensureEsbuildBinary(): string | undefined {
  const binary = resolveUnpackedEsbuildBinary();
  if (binary) process.env.ESBUILD_BINARY_PATH = binary;
  return binary;
}
