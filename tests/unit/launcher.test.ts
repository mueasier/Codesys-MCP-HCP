import { EventEmitter } from 'events';
import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { ChildProcess, SpawnOptions } from 'child_process';
import { CodesysLauncher } from '../../src/launcher';
import { IpcClient } from '../../src/ipc';
import { LauncherConfig } from '../../src/types';

type LauncherInternals = {
  pid: number | null;
  sessionsRoot: string;
  spawnProcess: (
    command: string,
    args: readonly string[],
    options: SpawnOptions
  ) => ChildProcess;
  launchLockPath(): string;
  reapStaleLaunchLock(lockPath: string): boolean;
};

const tempRoots: string[] = [];

function createTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'codesys-launcher-test-'));
  tempRoots.push(root);
  return root;
}

function createConfig(root: string): LauncherConfig {
  const codesysPath = path.join(root, 'CODESYS.exe');
  fs.writeFileSync(codesysPath, 'test executable');
  return {
    codesysPath,
    profileName: 'Test Profile',
    workspaceDir: root,
  };
}

function internals(launcher: CodesysLauncher): LauncherInternals {
  return launcher as unknown as LauncherInternals;
}

function createMockChild(pid: number): ChildProcess {
  const child = new EventEmitter() as ChildProcess;
  Object.defineProperty(child, 'pid', { value: pid, configurable: true });
  child.unref = vi.fn() as unknown as ChildProcess['unref'];
  child.kill = vi.fn(() => true) as unknown as ChildProcess['kill'];
  queueMicrotask(() => child.emit('spawn'));
  return child;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe('CodesysLauncher', () => {
  it('rejects launch when CODESYS exe not found', async () => {
    const launcher = new CodesysLauncher({
      codesysPath: 'C:\\nonexistent\\CODESYS.exe',
      profileName: 'Test Profile',
      workspaceDir: os.tmpdir(),
    });

    await expect(launcher.launch()).rejects.toThrow(/not found/);
    const status = launcher.getStatus();
    expect(status.state).toBe('error');
  });

  it('getStatus reports stopped initially', () => {
    const launcher = new CodesysLauncher({
      codesysPath: 'C:\\nonexistent\\CODESYS.exe',
      profileName: 'Test Profile',
      workspaceDir: os.tmpdir(),
    });

    const status = launcher.getStatus();
    expect(status.state).toBe('stopped');
    expect(status.pid).toBeNull();
    expect(status.sessionId).toBeNull();
  });

  it('isRunning returns false when not launched', () => {
    const launcher = new CodesysLauncher({
      codesysPath: 'C:\\nonexistent\\CODESYS.exe',
      profileName: 'Test Profile',
      workspaceDir: os.tmpdir(),
    });

    expect(launcher.isRunning()).toBe(false);
  });

  it('executeScript rejects when not ready', async () => {
    const launcher = new CodesysLauncher({
      codesysPath: 'C:\\nonexistent\\CODESYS.exe',
      profileName: 'Test Profile',
      workspaceDir: os.tmpdir(),
    });

    await expect(launcher.executeScript('print("hi")')).rejects.toThrow(/state is 'stopped'/);
  });

  it('treats EPERM from process.kill(pid, 0) as alive', () => {
    const root = createTempRoot();
    const launcher = new CodesysLauncher(createConfig(root));
    internals(launcher).pid = 4242;
    const error = Object.assign(new Error('access denied'), { code: 'EPERM' });
    vi.spyOn(process, 'kill').mockImplementation(() => { throw error; });

    expect(launcher.isRunning()).toBe(true);
  });

  it('serializes concurrent launches and adopts the single created session', async () => {
    const root = createTempRoot();
    const sessionsRoot = path.join(root, 'sessions');
    const config = createConfig(root);
    const first = new CodesysLauncher(config);
    const second = new CodesysLauncher(config);
    internals(first).sessionsRoot = sessionsRoot;
    internals(second).sessionsRoot = sessionsRoot;

    vi.spyOn(process, 'kill').mockImplementation(() => true);
    vi.spyOn(IpcClient.prototype, 'sendCommand').mockImplementation(async (content) => ({
      requestId: 'probe',
      success: true,
      output: content,
      error: '',
      timestamp: Date.now(),
    }));
    let spawnCount = 0;
    const spawnProcess = (_command: string, args: readonly string[]): ChildProcess => {
      spawnCount++;
      const scriptArg = args.find((arg) => arg.startsWith('--runscript='));
      if (!scriptArg) throw new Error('Missing --runscript argument');
      const ipcDir = path.dirname(scriptArg.slice('--runscript='.length));
      const child = createMockChild(4242);
      setTimeout(() => {
        fs.writeFileSync(path.join(ipcDir, 'ready.signal'), JSON.stringify({
          pid: 4242,
          ipc_dir: ipcDir,
          timestamp: Date.now() / 1000,
          python_version: 'Test Profile',
        }));
      }, 10);
      return child;
    };
    internals(first).spawnProcess = spawnProcess;
    internals(second).spawnProcess = spawnProcess;

    await Promise.all([first.launch(), second.launch()]);

    expect(spawnCount).toBe(1);
    expect(first.getStatus().state).toBe('ready');
    expect(second.getStatus().state).toBe('ready');
    expect(second.getStatus().sessionId).toBe(first.getStatus().sessionId);
    expect([first.ownsCurrentSession(), second.ownsCurrentSession()].sort()).toEqual([false, true]);

    const readyPath = path.join(first.getStatus().ipcDir!, 'ready.signal');
    const adopted = first.ownsCurrentSession() ? second : first;
    adopted.detach();
    expect(fs.existsSync(readyPath)).toBe(true);
    (first.ownsCurrentSession() ? first : second).detach();
  });

  it('atomically recovers a launch lock whose owner is dead', () => {
    const root = createTempRoot();
    const launcher = new CodesysLauncher(createConfig(root));
    const privateLauncher = internals(launcher);
    privateLauncher.sessionsRoot = path.join(root, 'sessions');
    const lockPath = privateLauncher.launchLockPath();
    fs.mkdirSync(lockPath, { recursive: true });
    fs.writeFileSync(path.join(lockPath, 'owner.json'), JSON.stringify({
      ownerPid: 999999,
      token: 'dead-owner',
      sessionId: 'missing-session',
      createdAt: Date.now() - 60_000,
    }));
    const error = Object.assign(new Error('no such process'), { code: 'ESRCH' });
    vi.spyOn(process, 'kill').mockImplementation(() => { throw error; });

    expect(privateLauncher.reapStaleLaunchLock(lockPath)).toBe(true);
    expect(fs.existsSync(lockPath)).toBe(false);
  });

  it('rejects a stale session when its reused PID has no responsive watcher', async () => {
    const root = createTempRoot();
    const sessionsRoot = path.join(root, 'sessions');
    const config = createConfig(root);
    const launcher = new CodesysLauncher(config);
    const privateLauncher = internals(launcher);
    privateLauncher.sessionsRoot = sessionsRoot;

    const staleDir = path.join(sessionsRoot, 'stale-session');
    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(path.join(staleDir, 'ready.signal'), JSON.stringify({
      pid: 4242,
      ipc_dir: staleDir,
      timestamp: Date.now() / 1000,
      python_version: config.profileName,
    }));

    vi.spyOn(process, 'kill').mockImplementation(() => true);
    vi.spyOn(IpcClient.prototype, 'sendCommand').mockRejectedValue(
      new Error('probe timed out')
    );

    let spawnCount = 0;
    privateLauncher.spawnProcess = (_command, args) => {
      spawnCount++;
      const scriptArg = args.find((arg) => arg.startsWith('--runscript='));
      if (!scriptArg) throw new Error('Missing --runscript argument');
      const ipcDir = path.dirname(scriptArg.slice('--runscript='.length));
      const child = createMockChild(5252);
      setTimeout(() => {
        fs.writeFileSync(path.join(ipcDir, 'ready.signal'), JSON.stringify({
          pid: 5252,
          ipc_dir: ipcDir,
          timestamp: Date.now() / 1000,
          python_version: config.profileName,
        }));
      }, 10);
      return child;
    };

    await launcher.launch();

    expect(spawnCount).toBe(1);
    expect(launcher.getStatus().state).toBe('ready');
    expect(launcher.getStatus().pid).toBe(5252);
    expect(launcher.getStatus().sessionId).not.toBe('stale-session');
    expect(launcher.ownsCurrentSession()).toBe(true);
    launcher.detach();
  });

  it('adopts a pending session after its launcher exits before ready', async () => {
    const root = createTempRoot();
    const config = createConfig(root);
    const launcher = new CodesysLauncher(config);
    const privateLauncher = internals(launcher);
    privateLauncher.sessionsRoot = path.join(root, 'sessions');

    const sessionId = 'pending-session';
    const sessionDir = path.join(privateLauncher.sessionsRoot, sessionId);
    fs.mkdirSync(sessionDir, { recursive: true });
    const normalizedPath = process.platform === 'win32'
      ? path.resolve(config.codesysPath).toLowerCase()
      : path.resolve(config.codesysPath);
    fs.writeFileSync(path.join(sessionDir, 'session.json'), JSON.stringify({
      sessionId,
      codesysPath: normalizedPath,
      profileName: config.profileName,
      launcherPid: 999999,
      createdAt: Date.now(),
    }));

    const lockPath = privateLauncher.launchLockPath();
    fs.mkdirSync(lockPath, { recursive: true });
    fs.writeFileSync(path.join(lockPath, 'owner.json'), JSON.stringify({
      ownerPid: 999999,
      token: 'dead-launcher',
      sessionId,
      createdAt: Date.now(),
    }));

    privateLauncher.spawnProcess = vi.fn(() => { throw new Error('must not spawn'); });
    const deadOwnerError = Object.assign(new Error('no such process'), { code: 'ESRCH' });
    vi.spyOn(process, 'kill').mockImplementation((pid) => {
      if (pid === 999999) {
        throw deadOwnerError;
      }
      return true;
    });
    vi.spyOn(IpcClient.prototype, 'sendCommand').mockResolvedValue({
      requestId: 'probe',
      success: false,
      output: '',
      error: 'Marshal error: primary-thread API unavailable',
      timestamp: Date.now(),
    });
    setTimeout(() => {
      fs.writeFileSync(path.join(sessionDir, 'ready.signal'), JSON.stringify({
        pid: 4242,
        ipc_dir: sessionDir,
        timestamp: Date.now() / 1000,
      }));
    }, 10);

    await launcher.launch();
    expect(privateLauncher.spawnProcess).not.toHaveBeenCalled();
    expect(launcher.getStatus().sessionId).toBe(sessionId);
    expect(launcher.ownsCurrentSession()).toBe(false);
    expect(fs.existsSync(lockPath)).toBe(false);
    launcher.detach();
  });
});
