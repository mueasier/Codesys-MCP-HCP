import { describe, expect, it } from 'vitest';
import {
  CLI_NAME,
  DEFAULT_HCPWORKS3_PATH,
  DEFAULT_HCPWORKS3_PROFILE,
  resolveHcpWorks3Path,
  resolveHcpWorks3Profile,
} from '../../src/cli-config';

describe('CLI configuration', () => {
  it('uses the HCP command name and defaults', () => {
    expect(CLI_NAME).toBe('hcp-mcp-persistent');
    expect(resolveHcpWorks3Path({})).toBe(DEFAULT_HCPWORKS3_PATH);
    expect(resolveHcpWorks3Profile({})).toBe(DEFAULT_HCPWORKS3_PROFILE);
  });

  it('prefers HCP environment variables and supports legacy aliases', () => {
    expect(resolveHcpWorks3Path({ CODESYS_PATH: 'legacy.exe' })).toBe('legacy.exe');
    expect(resolveHcpWorks3Profile({ CODESYS_PROFILE: 'Legacy Profile' })).toBe('Legacy Profile');
    expect(resolveHcpWorks3Path({
      HCPWORKS3_PATH: 'hcp.exe',
      CODESYS_PATH: 'legacy.exe',
    })).toBe('hcp.exe');
    expect(resolveHcpWorks3Profile({
      HCPWORKS3_PROFILE: 'HCP Profile',
      CODESYS_PROFILE: 'Legacy Profile',
    })).toBe('HCP Profile');
  });
});
