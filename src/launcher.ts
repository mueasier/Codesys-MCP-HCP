/**
 * CODESYS launcher — spawns CODESYS with UI and watcher script,
 * tracks process lifecycle, delegates to IPC for command execution.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash } from 'crypto';
import { spawn, ChildProcess, SpawnOptions } from 'child_process';
import { v4 as uuidv4 } from 'uuid';
import { LauncherConfig, LauncherStatus, CodesysState, IpcResult, ScriptExecutor } from './types';
import { IpcClient, DEFAULT_IPC_CONFIG } from './ipc';
import { ScriptManager } from './script-manager';
import { launcherLog } from './logger';

const SESSION_DIR_PREFIX = 'codesys-mcp-persistent';
// Cold first-launch of CODESYS V3.5 SP16 Patch 5 takes ~120s on a bench PC
// before the watcher writes ready.signal. Default was 60s, which landed us
// in 'error' state every time. Override via CODESYS_MCP_READY_TIMEOUT_MS.
const READY_TIMEOUT_MS = Number(process.env.CODESYS_MCP_READY_TIMEOUT_MS) > 0
  ? Number(process.env.CODESYS_MCP_READY_TIMEOUT_MS)
  : 180_000;
const READY_POLL_MS = 500;
const SHUTDOWN_WAIT_MS = 5_000;
const HEALTH_CHECK_INTERVAL_MS = 5_000;
const LOCK_POLL_MS = 250;
const LOCK_INITIALIZATION_GRACE_MS = 5_000;
const ADOPTION_PROBE_TIMEOUT_MS = Number(process.env.CODESYS_MCP_ADOPTION_PROBE_TIMEOUT_MS) > 0
  ? Number(process.env.CODESYS_MCP_ADOPTION_PROBE_TIMEOUT_MS)
  : 5_000;

interface LaunchLockOwner {
  ownerPid: number;
  token: string;
  sessionId: string;
  createdAt: number;
}

interface LaunchLockHandle {
  path: string;
  token: string;
  sessionId: string;
}

interface SessionMetadata {
  sessionId: string;
  codesysPath: string;
  profileName: string;
  launcherPid: number;
  createdAt: number;
}

type SpawnProcess = (
  command: string,
  args: readonly string[],
  options: SpawnOptions
) => ChildProcess;

export class CodesysLauncher implements ScriptExecutor {
  private config: LauncherConfig;
  private state: CodesysState = 'stopped';
  private pid: number | null = null;
  private sessionId: string | null = null;
  private ipcDir: string | null = null;
  private ipcClient: IpcClient | null = null;
  private process: ChildProcess | null = null;
  private startedAt: number | null = null;
  private lastError: string | null = null;
  private healthInterval: ReturnType<typeof setInterval> | null = null;
  private stateChangeCallbacks: Array<(state: CodesysState) => void> = [];
  private spawnProcess: SpawnProcess = spawn;
  private launchGeneration = 0;
  private sessionsRoot = path.join(os.tmpdir(), SESSION_DIR_PREFIX);
  private ownsSession = false;

  constructor(config: LauncherConfig) {
    this.config = config;
  }

  /**
   * Scan %TEMP%/codesys-mcp-persistent/ for an existing live session and
   * adopt it. Used at first launch() after an MCP-server restart, where the
   * previous server left a perfectly good CODESYS+watcher running but the
   * fresh CodesysLauncher has no PID recorded. Returns true if a session
   * was adopted (state set to 'ready'), false otherwise.
   *
   * Adoption rules:
   *   - The session's ready.signal must exist and parse as JSON.
   *   - The PID recorded in ready.signal must still be alive.
   *   - The watcher must answer an IPC identity probe. PID liveness alone is
   *     insufficient because Windows can reuse a dead CODESYS PID.
   *   - The recorded profile must match config.profileName (skip if mismatched).
   *   - When multiple candidates exist, prefer the most-recently-modified
   *     ready.signal (newest live session).
   */
  private async tryAdoptExistingSession(): Promise<boolean> {
    try {
      if (!fs.existsSync(this.sessionsRoot)) return false;
      const entries = fs.readdirSync(this.sessionsRoot, { withFileTypes: true });
      const candidates: Array<{
        dir: string;
        pid: number;
        mtime: number;
        createdAt: number;
      }> = [];
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        const dir = path.join(this.sessionsRoot, ent.name);
        const sigPath = path.join(dir, 'ready.signal');
        if (!fs.existsSync(sigPath)) continue;

        const ipcClient = new IpcClient({ baseDir: dir, ...DEFAULT_IPC_CONFIG });
        const ready = await ipcClient.readReadySignal();
        if (!ready || !this.isPidAlive(ready.pid)) continue;

        const metadata = this.readSessionMetadata(dir);
        if (metadata) {
          if (metadata.sessionId !== ent.name ||
              metadata.codesysPath !== this.normalizedCodesysPath() ||
              metadata.profileName !== this.config.profileName) {
            continue;
          }
        } else if (!ready.python_version?.includes(this.config.profileName)) {
          // Legacy sessions have no session.json. Only adopt when the vendor's
          // Python version string proves the configured profile matches.
          continue;
        }

        const mtime = fs.statSync(sigPath).mtimeMs;
        candidates.push({
          dir,
          pid: ready.pid,
          mtime,
          createdAt: metadata?.createdAt ?? mtime,
        });
      }
      if (candidates.length === 0) return false;
      candidates.sort((a, b) => b.mtime - a.mtime);
      for (const chosen of candidates) {
        const ipcClient = new IpcClient({ baseDir: chosen.dir, ...DEFAULT_IPC_CONFIG });
        await ipcClient.ensureDirectories();
        if (!await this.probeSession(ipcClient, chosen.pid, chosen.dir)) continue;

        launcherLog.info(`Adopting existing session: PID ${chosen.pid} dir ${chosen.dir}`);
        this.sessionId = path.basename(chosen.dir);
        this.ipcDir = chosen.dir;
        this.ipcClient = ipcClient;
        this.pid = chosen.pid;
        this.process = null; // we didn't spawn it; no ChildProcess handle
        this.startedAt = chosen.createdAt;
        this.lastError = null;
        this.ownsSession = false;
        this.setState('ready');
        this.startHealthMonitor();
        return true;
      }
      return false;
    } catch (err) {
      launcherLog.warn(`Adoption scan failed: ${err}`);
      return false;
    }
  }

  /** Launch CODESYS while serializing startup across MCP server processes. */
  async launch(): Promise<void> {
    if (this.state === 'ready' || this.state === 'launching') {
      launcherLog.warn(`Cannot launch: state is ${this.state}`);
      return;
    }

    const launchLock = await this.acquireLaunchLock();
    if (!launchLock) return;
    try {
      const lockedState: CodesysState = this.getStatus().state;
      if (lockedState === 'ready' || lockedState === 'launching') return;
      await this.launchWithLock(launchLock.sessionId);
    } finally {
      this.releaseLaunchLock(launchLock);
    }
  }

  /** Launch CODESYS with UI and watcher script. Caller must hold the launch lock. */
  private async launchWithLock(pendingSessionId: string): Promise<void> {
    if (this.state === 'ready' || this.state === 'launching') {
      launcherLog.warn(`Cannot launch: state is ${this.state}`);
      return;
    }

    // First: try to adopt an existing live session left by a previous MCP
    // server process. This closes out the "orphan CODESYS on MCP restart"
    // problem — without it, a /mcp reconnect spawns a second CODESYS on top
    // of the live one and they fight for project lockfiles. Only runs on a
    // genuinely fresh launcher (no PID recorded yet); after that the
    // error-recovery path below handles same-process retries.
    if (this.pid === null && this.state === 'stopped') {
      if (await this.tryAdoptExistingSession()) {
        return;
      }
    }

    // Recovery path: we previously timed out, but the CODESYS process the
    // launcher spawned is still alive and its watcher has now written
    // ready.signal (or is about to). Re-attach rather than spawning a fresh
    // CODESYS on top — two instances would fight for project lockfiles. Cold
    // SP16 P5 launches frequently exceed the historical 60s budget, so this
    // path also covers the "MCP gave up too early" case independently of the
    // timeout bump above.
    if (this.state === 'error' && this.pid !== null && this.ipcDir && this.ipcClient) {
      const stillAlive = this.isRunning();
      if (stillAlive) {
        const readyNow = await this.ipcClient.isReady();
        if (readyNow) {
          launcherLog.info(`Recovery: live PID ${this.pid} watcher already ready; attaching`);
          this.lastError = null;
          if (this.startedAt === null) this.startedAt = Date.now();
          this.setState('ready');
          this.startHealthMonitor();
          return;
        }
        launcherLog.warn(`Recovery: PID ${this.pid} alive but watcher not ready yet — polling without respawn`);
        this.setState('launching');
        const recoverStart = Date.now();
        while (Date.now() - recoverStart < READY_TIMEOUT_MS) {
          if (await this.ipcClient.isReady()) {
            this.lastError = null;
            if (this.startedAt === null) this.startedAt = Date.now();
            this.setState('ready');
            launcherLog.info('CODESYS watcher is ready (recovery path)');
            this.startHealthMonitor();
            return;
          }
          await this.sleep(READY_POLL_MS);
        }
        this.lastError = `Recovery: PID ${this.pid} still no ready.signal after ${READY_TIMEOUT_MS}ms`;
        this.setState('error');
        throw new Error(this.lastError);
      }
      // Recorded PID is dead — clear it and fall through to a fresh spawn.
      launcherLog.info(`Recovery: PID ${this.pid} no longer alive; spawning fresh`);
      this.pid = null;
      this.process = null;
    }

    // Validate CODESYS exe exists
    if (!fs.existsSync(this.config.codesysPath)) {
      const err = `CODESYS executable not found: ${this.config.codesysPath}`;
      this.setState('error');
      this.lastError = err;
      throw new Error(err);
    }

    // Optional: kill any pre-existing CODESYS.exe before launching. This is
    // only useful in dev to clean up after an MCP server restart that left
    // the old CODESYS detached and holding a project lock. It is OFF by
    // default because killing an unrelated CODESYS instance the user is
    // working in would lose unsaved work. Opt in with --kill-existing-codesys.
    if (this.config.killExistingCodesys === true && process.platform === 'win32') {
      try {
        const { execSync } = require('child_process');
        const exeBase = path.basename(this.config.codesysPath);
        try {
          execSync(`taskkill /F /T /IM "${exeBase}"`, { timeout: 10_000, stdio: 'ignore' });
          launcherLog.info(`Killed pre-existing ${exeBase} processes (opted-in via --kill-existing-codesys).`);
          await this.sleep(2_000);
        } catch {
          // Most common failure: no process found. That's the normal case.
        }
      } catch (killErr) {
        launcherLog.warn(`Pre-launch kill skipped: ${killErr}`);
      }
    }

    this.setState('launching');
    this.sessionId = pendingSessionId;
    this.ipcDir = path.join(this.sessionsRoot, this.sessionId);

    launcherLog.info(`Session ${this.sessionId} — IPC dir: ${this.ipcDir}`);

    // Create IPC client and directories
    this.ipcClient = new IpcClient({
      baseDir: this.ipcDir,
      ...DEFAULT_IPC_CONFIG,
    });
    await this.ipcClient.ensureDirectories();
    this.writeSessionMetadata();
    this.ownsSession = true;

    // Prepare watcher script with interpolated IPC path. ScriptManager.
    // interpolate() now Python-escapes the value, so no manual pre-escape.
    const scriptManager = new ScriptManager();
    const watcherTemplate = scriptManager.loadTemplate('watcher');
    const watcherContent = scriptManager.interpolate(watcherTemplate, {
      IPC_BASE_DIR: this.ipcDir,
    });

    // Write interpolated watcher to IPC directory
    const watcherPath = path.join(this.ipcDir, 'watcher.py');
    fs.writeFileSync(watcherPath, watcherContent, 'utf-8');

    // Prefer direct spawning so the child PID is the real CODESYS PID.
    // Vendor launchers that reject CreateProcess with EACCES/EPERM are retried
    // through Node's platform shell; ready.signal then supplies the real PID.
    const codesysArgs = [
      `--profile=${this.config.profileName}`,
      `--runscript=${watcherPath}`,
    ];
    const codesysDir = path.dirname(this.config.codesysPath);
    const launchGeneration = ++this.launchGeneration;
    const launchStartedAt = Date.now();

    launcherLog.info(`Spawning: ${this.config.codesysPath} ${codesysArgs.join(' ')}`);

    let launchedViaShell = false;
    let shellExitCode: number | null | undefined;
    try {
      this.process = await this.spawnAndWait(this.config.codesysPath, codesysArgs, {
        detached: true,
        shell: false,
        windowsHide: false,
        stdio: 'ignore',
        cwd: codesysDir,
      });
      this.pid = this.process.pid ?? null;
      launcherLog.info(`CODESYS spawned directly with PID ${this.pid}`);
    } catch (directError) {
      if (!this.isSpawnPermissionError(directError)) {
        throw this.recordLaunchError('Direct CODESYS launch failed', directError);
      }

      launchedViaShell = true;
      this.pid = null;
      launcherLog.warn(
        `Direct spawn was denied; retrying through Node shell: ${this.errorMessage(directError)}`
      );

      try {
        const shellCommand = this.buildShellCommand(this.config.codesysPath, codesysArgs);
        this.process = await this.spawnAndWait(shellCommand, [], {
          detached: true,
          shell: true,
          windowsHide: false,
          stdio: 'ignore',
          cwd: codesysDir,
        });
        launcherLog.info(`Node shell wrapper spawned with PID ${this.process.pid ?? null}`);
      } catch (shellError) {
        throw this.recordLaunchError('Node shell fallback failed', shellError);
      }
    }

    const launchedProcess = this.process;
    launchedProcess.unref();
    launchedProcess.on('error', (error) => {
      if (this.launchGeneration !== launchGeneration || this.process !== launchedProcess) return;
      this.lastError = `${launchedViaShell ? 'Node shell wrapper' : 'CODESYS process'} error: ${this.errorMessage(error)}`;
      this.pid = null;
      this.process = null;
      this.setState('error');
    });
    launchedProcess.on('exit', (code) => {
      if (this.launchGeneration !== launchGeneration) return;

      if (launchedViaShell) {
        shellExitCode = code;
        launcherLog.debug(`Node shell wrapper exited with code ${code}`);
        if (this.process === launchedProcess) this.process = null;
        if (code !== 0 && this.state === 'launching') {
          this.lastError = `Node shell wrapper exited with code ${code}`;
          this.setState('error');
        }
        return;
      }

      if (this.process !== launchedProcess) return;
      launcherLog.warn(`CODESYS process exited with code ${code}`);
      if (this.state !== 'stopping') {
        this.lastError = `CODESYS exited unexpectedly (code ${code})`;
        this.setState('error');
      }
      this.pid = null;
      this.process = null;
    });

    // Poll for ready.signal. Shell launch must provide a complete, current
    // signal before its PID can be trusted.
    const readyStart = Date.now();
    while (Date.now() - readyStart < READY_TIMEOUT_MS) {
      if (this.launchGeneration !== launchGeneration || this.state === 'stopping') {
        throw new Error('CODESYS launch cancelled');
      }
      if (this.state === 'error') {
        throw new Error(this.lastError ?? `CODESYS launch failed (shell exit ${shellExitCode})`);
      }

      let ready = false;
      const signal = await this.ipcClient.readReadySignal();
      if (signal && signal.timestamp * 1000 >= launchStartedAt - READY_POLL_MS &&
          this.isPidAlive(signal.pid)) {
        if (this.pid !== signal.pid) {
          launcherLog.info(`Adopted CODESYS PID ${signal.pid} from ready.signal`);
        }
        this.pid = signal.pid;
        if (launchedViaShell || launchedProcess.pid !== signal.pid) {
          this.process = null;
        }
        ready = true;
      }

      if (ready) {
        this.setState('ready');
        this.startedAt = Date.now();
        launcherLog.info('CODESYS watcher is ready');
        this.startHealthMonitor();
        return;
      }
      await this.sleep(READY_POLL_MS);
    }

    // Timeout — watcher never signaled ready
    this.lastError = `Watcher did not signal ready within ${READY_TIMEOUT_MS}ms`;
    this.setState('error');
    throw new Error(this.lastError);
  }

  /** Graceful shutdown */
  async shutdown(): Promise<void> {
    if (this.state === 'stopped' || this.state === 'stopping') return;

    this.launchGeneration++;
    this.setState('stopping');
    this.stopHealthMonitor();
    const processAtShutdown = this.process;

    // Try to close projects and quit CODESYS gracefully via script
    if (this.ipcClient && this.state !== 'error') {
      try {
        launcherLog.info('Sending quit script to close projects and exit CODESYS...');
        await this.ipcClient.sendCommand(`
import sys
try:
    import scriptengine as se
    # Close all open projects without saving (save should be done before shutdown)
    for p in list(se.projects):
        try:
            p.close()
        except:
            pass
    print("Projects closed")
except:
    pass
# Request CODESYS to quit
try:
    import scriptengine as se
    se.system.exit()
except:
    pass
print("SCRIPT_SUCCESS")
sys.exit(0)
`, 10_000);
      } catch {
        launcherLog.debug('Quit script timed out or failed (expected if CODESYS exits)');
      }
    }

    // Send terminate signal to watcher
    if (this.ipcClient) {
      try {
        await this.ipcClient.sendTerminate();
      } catch {
        launcherLog.warn('Failed to send terminate signal');
      }
    }

    // Wait for process exit
    if (this.pid !== null) {
      const waitStart = Date.now();
      while (Date.now() - waitStart < SHUTDOWN_WAIT_MS) {
        if (!this.isRunning()) break;
        await this.sleep(500);
      }

      // Force kill if still alive
      if (this.isRunning() && this.pid !== null) {
        launcherLog.warn('Force-killing CODESYS process');
        try {
          // On Windows, use taskkill for reliable process termination
          if (process.platform === 'win32') {
            const { execSync } = require('child_process');
            try {
              // First try graceful close (WM_CLOSE)
              execSync(`taskkill /PID ${this.pid}`, { timeout: 5000, stdio: 'ignore' });
              await this.sleep(3_000);
            } catch { /* ignore */ }
            if (this.isRunning()) {
              // Force kill
              try {
                execSync(`taskkill /F /PID ${this.pid}`, { timeout: 5000, stdio: 'ignore' });
              } catch { /* ignore */ }
            }
          } else if (this.process) {
            this.process.kill('SIGTERM');
            await this.sleep(2_000);
            if (this.isRunning() && this.process) {
              this.process.kill('SIGKILL');
            }
          }
        } catch {
          launcherLog.warn('Failed to kill CODESYS process');
        }
      }
    }

    if (this.pid === null && processAtShutdown) {
      try {
        processAtShutdown.kill();
      } catch {
        launcherLog.warn('Failed to stop launch wrapper process');
      }
    }

    // Clean up IPC directory
    if (this.ipcClient) {
      await this.ipcClient.cleanup();
    }

    this.pid = null;
    this.process = null;
    this.ipcClient = null;
    this.sessionId = null;
    this.ipcDir = null;
    this.startedAt = null;
    this.ownsSession = false;
    this.setState('stopped');
    launcherLog.info('Shutdown complete');
  }

  /** Execute a script through the IPC channel */
  async executeScript(content: string, timeoutMs?: number): Promise<IpcResult> {
    if (this.state !== 'ready' || !this.ipcClient) {
      throw new Error(`Cannot execute script: launcher state is '${this.state}'`);
    }
    return this.ipcClient.sendCommand(content, timeoutMs);
  }

  /** Get current launcher status */
  getStatus(): LauncherStatus {
    return {
      state: this.state,
      pid: this.pid,
      sessionId: this.sessionId,
      ipcDir: this.ipcDir,
      startedAt: this.startedAt,
      lastError: this.lastError,
    };
  }

  /** Check if the CODESYS process is still alive */
  isRunning(): boolean {
    return this.pid !== null && this.isPidAlive(this.pid);
  }

  /** Whether this launcher process created the currently attached session. */
  ownsCurrentSession(): boolean {
    return this.ownsSession;
  }

  /** Detach this MCP client without terminating a shared CODESYS session. */
  detach(): void {
    this.launchGeneration++;
    this.stopHealthMonitor();
    this.pid = null;
    this.process = null;
    this.ipcClient = null;
    this.sessionId = null;
    this.ipcDir = null;
    this.startedAt = null;
    this.lastError = null;
    this.ownsSession = false;
    this.setState('stopped');
    launcherLog.info('Detached from CODESYS session');
  }

  /** Register callback for state changes */
  onStateChange(callback: (state: CodesysState) => void): void {
    this.stateChangeCallbacks.push(callback);
  }

  private setState(state: CodesysState): void {
    const prev = this.state;
    this.state = state;
    if (prev !== state) {
      launcherLog.info(`State: ${prev} -> ${state}`);
      for (const cb of this.stateChangeCallbacks) {
        try { cb(state); } catch { /* ignore callback errors */ }
      }
    }
  }

  private startHealthMonitor(): void {
    this.healthInterval = setInterval(() => {
      if (this.state === 'ready' && !this.isRunning()) {
        launcherLog.error('Health check: CODESYS process died');
        this.lastError = 'CODESYS process died unexpectedly';
        this.pid = null;
        this.process = null;
        this.setState('error');
        this.stopHealthMonitor();
      }
    }, HEALTH_CHECK_INTERVAL_MS);
  }

  private stopHealthMonitor(): void {
    if (this.healthInterval) {
      clearInterval(this.healthInterval);
      this.healthInterval = null;
    }
  }

  private normalizedCodesysPath(): string {
    const resolved = path.resolve(this.config.codesysPath);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  }

  private async probeSession(ipcClient: IpcClient, pid: number, dir: string): Promise<boolean> {
    try {
      const result = await ipcClient.sendCommand('pass', ADOPTION_PROBE_TIMEOUT_MS);
      if (!result.success) {
        launcherLog.debug(
          `Session PID ${pid} dir ${dir} answered probe with script error: ${result.error}`
        );
      }
      return true;
    } catch (error) {
      launcherLog.warn(
        `Rejected unresponsive session PID ${pid} dir ${dir}: ${this.errorMessage(error)}`
      );
    }
    return false;
  }

  private launchLockPath(): string {
    const identity = JSON.stringify({
      codesysPath: this.normalizedCodesysPath(),
      profileName: this.config.profileName,
    });
    const key = createHash('sha256').update(identity).digest('hex');
    return path.join(this.sessionsRoot, 'locks', `${key}.lock`);
  }

  private async acquireLaunchLock(): Promise<LaunchLockHandle | null> {
    const lockPath = this.launchLockPath();
    fs.mkdirSync(path.dirname(lockPath), { recursive: true });
    const deadline = Date.now() + READY_TIMEOUT_MS + LOCK_INITIALIZATION_GRACE_MS;

    while (Date.now() < deadline) {
      const token = uuidv4();
      const sessionId = uuidv4();
      try {
        fs.mkdirSync(lockPath);
        const owner: LaunchLockOwner = {
          ownerPid: process.pid,
          sessionId,
          token,
          createdAt: Date.now(),
        };
        try {
          fs.writeFileSync(
            path.join(lockPath, 'owner.json'),
            JSON.stringify(owner),
            { encoding: 'utf-8', flag: 'wx' }
          );
        } catch (error) {
          fs.rmSync(lockPath, { recursive: true, force: true });
          throw error;
        }
        launcherLog.debug(`Acquired launch lock ${lockPath}`);
        return { path: lockPath, token, sessionId };
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code !== 'EEXIST') throw error;
      }

      if (await this.tryAdoptExistingSession()) {
        this.removeDeadLaunchLockAfterAdoption(lockPath);
        return null;
      }

      if (this.reapStaleLaunchLock(lockPath)) continue;
      await this.sleep(LOCK_POLL_MS);
    }

    throw new Error(`Timed out waiting for CODESYS launch lock: ${lockPath}`);
  }

  private releaseLaunchLock(lock: LaunchLockHandle): void {
    const owner = this.readLaunchLockOwner(lock.path);
    if (!owner || owner.token !== lock.token || owner.ownerPid !== process.pid) {
      launcherLog.warn(`Launch lock ownership changed before release: ${lock.path}`);
      return;
    }

    const releasedPath = `${lock.path}.released-${lock.token}`;
    try {
      fs.renameSync(lock.path, releasedPath);
      fs.rmSync(releasedPath, { recursive: true, force: true });
      launcherLog.debug(`Released launch lock ${lock.path}`);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT') launcherLog.warn(`Failed to release launch lock: ${error}`);
    }
  }

  private reapStaleLaunchLock(lockPath: string): boolean {
    let stale = false;
    const owner = this.readLaunchLockOwner(lockPath);
    if (owner) {
      if (this.isPidAlive(owner.ownerPid)) return false;
      const lockAge = Date.now() - owner.createdAt;
      const pendingSessionDir = path.join(this.sessionsRoot, owner.sessionId);
      if (fs.existsSync(pendingSessionDir)) {
        // The launcher may have exited while its detached CODESYS process is
        // still booting. Keep polling for that exact session until its normal
        // ready timeout expires instead of starting a duplicate instance.
        stale = lockAge > READY_TIMEOUT_MS + LOCK_INITIALIZATION_GRACE_MS;
      } else {
        stale = lockAge > LOCK_INITIALIZATION_GRACE_MS;
      }
    } else {
      try {
        stale = Date.now() - fs.statSync(lockPath).mtimeMs > LOCK_INITIALIZATION_GRACE_MS;
      } catch {
        return true;
      }
    }
    if (!stale) return false;

    const stalePath = `${lockPath}.stale-${uuidv4()}`;
    try {
      // Renaming the exact old directory is the stale-owner election. Only
      // the winner removes that renamed directory, never a replacement lock.
      fs.renameSync(lockPath, stalePath);
      fs.rmSync(stalePath, { recursive: true, force: true });
      launcherLog.warn(`Recovered stale launch lock ${lockPath}`);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT' && code !== 'EEXIST') {
        launcherLog.debug(`Stale launch lock recovery lost race: ${error}`);
      }
      return false;
    }
  }

  private removeDeadLaunchLockAfterAdoption(lockPath: string): void {
    const owner = this.readLaunchLockOwner(lockPath);
    if (!owner || this.isPidAlive(owner.ownerPid)) return;

    const adoptedPath = `${lockPath}.adopted-${uuidv4()}`;
    try {
      fs.renameSync(lockPath, adoptedPath);
      fs.rmSync(adoptedPath, { recursive: true, force: true });
      launcherLog.info(`Removed launch lock after adopting session ${this.sessionId}`);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT' && code !== 'EEXIST') {
        launcherLog.debug(`Adopted launch lock cleanup lost race: ${error}`);
      }
    }
  }

  private readLaunchLockOwner(lockPath: string): LaunchLockOwner | null {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(lockPath, 'owner.json'), 'utf-8')
      ) as Partial<LaunchLockOwner>;
      if (!Number.isSafeInteger(parsed.ownerPid) || (parsed.ownerPid ?? 0) <= 0 ||
          typeof parsed.token !== 'string' || parsed.token.length === 0 ||
          typeof parsed.sessionId !== 'string' || parsed.sessionId.length === 0 ||
          !Number.isFinite(parsed.createdAt)) {
        return null;
      }
      return parsed as LaunchLockOwner;
    } catch {
      return null;
    }
  }

  private writeSessionMetadata(): void {
    if (!this.sessionId || !this.ipcDir) throw new Error('Session is not initialized');
    const metadata: SessionMetadata = {
      sessionId: this.sessionId,
      codesysPath: this.normalizedCodesysPath(),
      profileName: this.config.profileName,
      launcherPid: process.pid,
      createdAt: Date.now(),
    };
    const metadataPath = path.join(this.ipcDir, 'session.json');
    const tempPath = `${metadataPath}.${uuidv4()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(metadata), 'utf-8');
    fs.renameSync(tempPath, metadataPath);
  }

  private readSessionMetadata(sessionDir: string): SessionMetadata | null {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(path.join(sessionDir, 'session.json'), 'utf-8')
      ) as Partial<SessionMetadata>;
      if (typeof parsed.sessionId !== 'string' || typeof parsed.codesysPath !== 'string' ||
          typeof parsed.profileName !== 'string' ||
          !Number.isSafeInteger(parsed.launcherPid) || (parsed.launcherPid ?? 0) <= 0 ||
          !Number.isFinite(parsed.createdAt)) {
        return null;
      }
      return parsed as SessionMetadata;
    } catch {
      return null;
    }
  }

  private spawnAndWait(
    command: string,
    args: readonly string[],
    options: SpawnOptions
  ): Promise<ChildProcess> {
    return new Promise((resolve, reject) => {
      let child: ChildProcess;
      let settled = false;
      try {
        child = this.spawnProcess(command, args, options);
      } catch (error) {
        reject(error);
        return;
      }

      child.once('spawn', () => {
        if (settled) return;
        settled = true;
        resolve(child);
      });
      child.once('error', (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      });
    });
  }

  private buildShellCommand(executable: string, args: readonly string[]): string {
    const profilePrefix = '--profile=';
    const scriptPrefix = '--runscript=';
    if (args.length !== 2 || !args[0].startsWith(profilePrefix) ||
        !args[1].startsWith(scriptPrefix)) {
      throw new Error('Unexpected CODESYS shell launch arguments');
    }

    const quotedExe = this.quoteShellArgument(executable);
    const quotedProfile = this.quoteShellArgument(args[0].slice(profilePrefix.length));
    const quotedScript = this.quoteShellArgument(args[1].slice(scriptPrefix.length));
    return `${quotedExe} --profile=${quotedProfile} --runscript=${quotedScript}`;
  }

  private quoteShellArgument(value: string): string {
    if (/[\0\r\n]/.test(value)) {
      throw new Error('Shell launch argument contains a forbidden control character');
    }

    if (process.platform === 'win32') {
      if (/["&|<>^%!]/.test(value)) {
        throw new Error('Shell launch argument contains an unsafe Windows shell character');
      }
      return `"${value}"`;
    }

    return `'${value.replace(/'/g, "'\\''")}'`;
  }

  private isSpawnPermissionError(error: unknown): boolean {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return code === 'EACCES' || code === 'EPERM';
  }

  private isPidAlive(pid: number): boolean {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException | undefined)?.code === 'EPERM';
    }
  }

  private recordLaunchError(prefix: string, error: unknown): Error {
    this.lastError = `${prefix}: ${this.errorMessage(error)}`;
    this.pid = null;
    this.process = null;
    this.setState('error');
    return new Error(this.lastError);
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
