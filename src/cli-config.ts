export const CLI_NAME = 'hcp-mcp-persistent';
export const DEFAULT_HCPWORKS3_PATH =
  'C:\\Program Files\\HCPWorks3_V1.4.0\\CODESYS\\Common\\HCPWorks3.exe';
export const DEFAULT_HCPWORKS3_PROFILE = 'HCP Works3 V1.4.0';

export function resolveHcpWorks3Path(env: NodeJS.ProcessEnv = process.env): string {
  return env.HCPWORKS3_PATH || env.CODESYS_PATH || DEFAULT_HCPWORKS3_PATH;
}

export function resolveHcpWorks3Profile(env: NodeJS.ProcessEnv = process.env): string {
  return env.HCPWORKS3_PROFILE || env.CODESYS_PROFILE || DEFAULT_HCPWORKS3_PROFILE;
}
