import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { sshManagerDataDir, upstreamPath } from './paths.js';

export interface ControlPlaneInfo {
  url: string;
  port: number;
  token: string;
  socketPath: string;
}

export interface ControlPlaneOptions {
  socketPath: string;
  dataDir?: string;
  startupTimeoutMs?: number;
  onExit?: (info: { code: number | null; signal: NodeJS.Signals | null }) => void;
}

const URL_PATTERN = /http:\/\/127\.0\.0\.1:(\d+)\/\?token=([0-9a-fA-F]+)/;
const DEFAULT_STARTUP_TIMEOUT_MS = 20_000;

/**
 * Runs `mcp-ssh-manager control --port 0` as a child of DSH. Its tokenised URL
 * is parsed from stdout and never logged or exposed to the browser.
 */
export class ControlPlaneProcess {
  private child: ChildProcess | undefined;
  private stderrTail = '';
  private started: ControlPlaneInfo | undefined;
  private stopping = false;
  private readonly startupTimeoutMs: number;

  constructor(private readonly options: ControlPlaneOptions) {
    this.startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
  }

  get info(): ControlPlaneInfo | undefined {
    return this.started;
  }

  async start(): Promise<ControlPlaneInfo> {
    const child = spawn(process.execPath, [upstreamPath('cli/control.js'), '--port', '0'], {
      env: this.childEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;

    const ready = new Promise<ControlPlaneInfo>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(
          new Error(
            `SSH Manager control plane did not become ready within ${this.startupTimeoutMs}ms${this.stderrSummary()}`,
          ),
        );
      }, this.startupTimeoutMs);
      timer.unref();

      let stdoutBuffer = '';
      const onStdout = (chunk: Buffer | string) => {
        stdoutBuffer += chunk.toString();
        const match = URL_PATTERN.exec(stdoutBuffer);
        if (!match) return;
        clearTimeout(timer);
        child.stdout?.off('data', onStdout);
        try {
          const url = match[0];
          const info: ControlPlaneInfo = {
            url,
            port: Number(match[1]),
            token: match[2]!,
            socketPath: this.options.socketPath,
          };
          this.started = info;
          resolve(info);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
      child.stdout?.on('data', onStdout);
      child.stderr?.on('data', (chunk: Buffer | string) => {
        this.stderrTail = truncateTail(this.stderrTail + chunk.toString(), 8_000);
      });
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(new Error(`failed to spawn SSH Manager control plane: ${error.message}`));
      });
      child.once('exit', (code, signal) => {
        clearTimeout(timer);
        this.child = undefined;
        if (!this.started && !this.stopping) {
          reject(
            new Error(
              `SSH Manager control plane exited during startup (code=${String(code)}, signal=${String(signal)})${this.stderrSummary()}`,
            ),
          );
        }
        if (!this.stopping) {
          this.options.onExit?.({ code, signal });
        }
        this.started = undefined;
      });
    });

    return ready;
  }

  async stop(): Promise<void> {
    const child = this.child;
    this.stopping = true;
    if (!child || child.exitCode !== null || child.signalCode !== null) {
      this.child = undefined;
      return;
    }
    const exited = once(child, 'exit').then(() => undefined);
    child.kill('SIGTERM');
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }, 5_000);
    timer.unref();
    try {
      await exited;
    } finally {
      clearTimeout(timer);
      this.child = undefined;
    }
  }

  private childEnv(): NodeJS.ProcessEnv {
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value;
    }
    env.SSH_MANAGER_PARENT_WATCH = '1';
    env.SSH_MANAGER_HOME = this.options.dataDir ?? sshManagerDataDir(process.env);
    env.SSH_MANAGER_APPROVAL_SOCKET = this.options.socketPath;
    return env;
  }

  private stderrSummary(): string {
    return this.stderrTail.trim() ? `\n${this.stderrTail.trim()}` : '';
  }
}

function truncateTail(text: string, max: number): string {
  return text.length <= max ? text : text.slice(text.length - max);
}
