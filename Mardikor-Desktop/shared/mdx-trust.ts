export type Level = 1 | 2 | 3 | 4;
export interface Grant {
  level: Level;
  storage: boolean;
  hosts: string[];
  device: boolean;
  timeout: number;
  memory: number;
}
export const safeGrant: Grant = {
  level: 1,
  storage: false,
  hosts: [],
  device: false,
  timeout: 20,
  memory: 512,
};
export interface TrustRecord extends Grant {
  key: string;
  root: string;
  digest: string;
  remember: boolean;
}
export interface TrustStatus extends TrustRecord {
  changed?: Level;
  protected: boolean;
  directory: boolean;
  modules: string[];
  packages: string[];
  requirements: string[];
}
export type TrustRequest =
  | { action: "status" }
  | { action: "list" }
  | { action: "revoke"; key: string }
  | {
      action: "grant";
      key: string;
      digest: string;
      remember: boolean;
      grant: Grant;
    };
export type TrustResponse = { status?: TrustStatus; records?: TrustRecord[] };
export function requested(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  const {
    recommended_level: level,
    requested_capabilities: caps,
    requested_network_hosts: hosts,
  } = value as Record<string, unknown>;
  return [
    ...(typeof level === "string" ? [level] : []),
    ...[caps, hosts].flatMap((v) =>
      Array.isArray(v) ? v.filter((x) => typeof x === "string") : [],
    ),
  ].slice(0, 100);
}
export function checkDeclaration(value: unknown) {
  if (!value || typeof value !== "object") return;
  for (const [key, item] of Object.entries(value)) {
    if (
      /^(?:is_?)?(?:trust(?:ed)?|auto_?(?:trust(?:ed)?|grant|approve|authorize|run)|grant(?:ed)?|authorized|permissions?|allow_?execution|remember|approved)(?:_.*)?$/i.test(
        key.replace(/([a-z])([A-Z])/g,"$1_$2").replaceAll("-","_"),
      )
    )
      throw Error("工程只能声明能力需求，不能记录授权 · " + key);
    checkDeclaration(item);
  }
}
