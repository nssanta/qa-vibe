/** Environment labels control policy; targets are supplied by the user. */
export type EnvName = "local" | "dev" | "prod";
export interface EnvUrls {
  web: string;
}
export interface EnvSafety {
  allowCreditSpend: boolean;
  allowDestructive: boolean;
}
export interface EnvProfile {
  name: EnvName;
  urls: EnvUrls;
  safety: EnvSafety;
}
export const ENV_NAMES: readonly EnvName[] = ["local", "dev", "prod"];
export const LOCAL_FIXTURE_URL = "http://127.0.0.1:4174";

/** No environment label supplies a remote host or enables privileged actions. */
export function builtinProfile(name: EnvName): EnvProfile {
  return {
    name,
    urls: { web: LOCAL_FIXTURE_URL },
    safety: { allowCreditSpend: false, allowDestructive: false },
  };
}
