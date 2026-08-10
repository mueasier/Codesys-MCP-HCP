#!/usr/bin/env node
/**
 * CLI entry point for hcp-mcp-persistent.
 */

import { program } from 'commander';
import {
  CLI_NAME,
  resolveHcpWorks3Path,
  resolveHcpWorks3Profile,
} from './cli-config';
import { startMcpServer } from './server';
import { ServerConfig, ExecutionMode } from './types';

let version = '0.1.0';
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pkg = require('../package.json');
  version = pkg.version;
} catch {
  // ignore
}

program
  .name(CLI_NAME)
  .description('MCP server for HCP Works3 with persistent UI instance')
  .version(version)
  .option(
    '-p, --codesys-path <path>',
    'Path to HCP Works3 executable',
    resolveHcpWorks3Path()
  )
  .option(
    '-f, --codesys-profile <profile>',
    'HCP Works3 profile name',
    resolveHcpWorks3Profile()
  )
  .option(
    '-w, --workspace <dir>',
    'Workspace directory for relative project paths',
    process.cwd()
  )
  .option(
    '-m, --mode <mode>',
    'Execution mode: persistent (UI) or headless (--noUI)',
    'persistent'
  )
  .option('--no-auto-launch', 'Do not auto-launch CODESYS on startup')
  .option('--fallback-headless', 'Fall back to headless if persistent fails', true)
  .option('--keep-alive', 'Keep CODESYS running after server stops', false)
  .option('--kill-existing-codesys', 'Kill any running configured IDE executable before launching (dev convenience; off by default)', false)
  .option('--timeout <ms>', 'Default command timeout in ms', '60000')
  .option('--verbose', 'Enable verbose logging')
  .option('--debug', 'Enable debug logging (more verbose)')
  .option('--detect', 'Detect installed HCP Works3 or CODESYS versions and exit')
  .parse(process.argv);

const opts = program.opts();

// Handle --detect flag
if (opts.detect) {
  import('fs').then((fs) => {
    import('path').then((pathMod) => {
      const dirs = [
        'C:\\Program Files',
        'C:\\Program Files (x86)',
      ];
      process.stderr.write('Scanning for HCP Works3 and CODESYS installations...\n\n');
      let found = 0;
      for (const base of dirs) {
        try {
          const entries = fs.readdirSync(base);
          for (const entry of entries) {
            const normalized = entry.toLowerCase();
            if (normalized.includes('hcpworks') || normalized.includes('codesys')) {
              const installDir = pathMod.join(base, entry);
              const candidates = [
                pathMod.join(installDir, 'CODESYS', 'Common', 'HCPWorks3.exe'),
                pathMod.join(installDir, 'CODESYS', 'Common', 'CODESYS.exe'),
              ];
              for (const executable of candidates) {
                if (fs.existsSync(executable)) {
                  process.stderr.write(`  [OK] ${installDir}\n`);
                  process.stderr.write(`        Exe: ${executable}\n`);
                  found++;
                  break;
                }
              }
            }
          }
        } catch {
          // dir doesn't exist
        }
      }
      process.stderr.write(`\nFound ${found} compatible installation(s).\n`);
      process.exit(0);
    });
  });
} else {
  // Build server config
  const config: ServerConfig = {
    codesysPath: opts.codesysPath.trim(),
    profileName: opts.codesysProfile.trim(),
    workspaceDir: opts.workspace.trim(),
    autoLaunch: opts.autoLaunch !== false,
    keepAlive: opts.keepAlive || false,
    killExistingCodesys: opts.killExistingCodesys || false,
    timeoutMs: parseInt(opts.timeout, 10) || 60000,
    fallbackHeadless: opts.fallbackHeadless !== false,
    verbose: opts.verbose || false,
    debug: opts.debug || false,
    mode: (opts.mode === 'headless' ? 'headless' : 'persistent') as ExecutionMode,
  };

  process.stderr.write(`Starting HCP Works3 MCP Server v${version}\n`);
  process.stderr.write(`  IDE Path: ${config.codesysPath}\n`);
  process.stderr.write(`  Profile: ${config.profileName}\n`);
  process.stderr.write(`  Mode: ${config.mode}\n`);
  process.stderr.write(`  Auto-launch: ${config.autoLaunch}\n`);

  startMcpServer(config).catch((err) => {
    process.stderr.write(`FATAL: ${err.message}\n`);
    process.exit(1);
  });
}
