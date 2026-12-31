import { mkdirSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ControlPlaneInfo } from './control-plane.js';
import { ControlPlaneProcess } from './control-plane.js';
import { McpBridge } from './mcp-bridge.js';
import { captureConnection } from './connection-trust.js';
import { ControlPlaneProxy } from './proxy.js';
import { buildDshTool, type DshToolDefinition } from './tools.js';
import { defaultApprovalSocketPath, PLUGIN_ID, ROUTE_PREFIX, sshManagerDataDir } from './paths.js';
import { migrateLegacyDataDir } from './data-migration.js';

export const name = PLUGIN_ID;
export const inject = ['webServer', 'tools', 'systemPrompt'] as const;

interface LoggerLike {
  info?(message: string): void;
  warn?(message: string): void;
  error?(message: string): void;
  debug?(message: string): void;
}

interface WebServerLike {
  register(route: {
    kind: 'prefix';
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
  }): () => void;
}

interface ToolsLike {
  register(definition: DshToolDefinition): () => void;
}

interface SystemPromptLike {
  section(section: { name: string; order: number; text: string }): () => void;
}

interface EffectScope {
  effect?(callback: () => () => void, name?: string): () => void;
  get?(name: string, required?: boolean): unknown;
}

interface PluginContext extends EffectScope {
  webServer: WebServerLike;
  tools: ToolsLike;
  systemPrompt?: SystemPromptLike;
  effect(callback: () => () => void, effectName?: string): () => void;
  inject?(deps: string[], callback: (scoped: EffectScope) => void, ...rest: unknown[]): void;
  get?(name: string, required?: boolean): unknown;
  logger?: LoggerLike;
}

const SYSTEM_PROMPT_SECTION: { name: string; order: number; text: string } = {
  name: 'plugin:dsh-ssh-manager',
  order: 60,
  text:
    'SSH Manager (dsh-ssh-manager): the ssh_manager_* tools are backed by the mcp-ssh-manager engine. ' +
    'Configure hosts, groups and approvals in the "SSH Manager" panel in the DSH sidebar. ' +
    'Commands that require approval fail closed when the panel/control plane is not running. ' +
    'Use ssh_manager_list_servers to inspect configured hosts. This plugin reuses the mcp-ssh-manager configuration and credentials (default $DSH_HOME/ssh-manager, fallback ~/.dsh/ssh-manager).',
};

export function apply(ctx: PluginContext): void {
  const logger = ctx.logger;
  const dataDir = sshManagerDataDir();
  const socketPath = defaultApprovalSocketPath();
  const getConnection = captureConnection(ctx as Parameters<typeof captureConnection>[0], 'dsh-ssh-manager: connection');

  let disposed = false;
  let readyState: 'starting' | 'ready' | 'failed' = 'starting';
  let resolveReady: ((info: ControlPlaneInfo | undefined) => void) | undefined;
  const ready = new Promise<ControlPlaneInfo | undefined>((resolve) => {
    resolveReady = resolve;
  });
  let readySettled = false;

  const settleReady = (info: ControlPlaneInfo | undefined) => {
    if (readySettled) return;
    readySettled = true;
    resolveReady?.(info);
  };

  let controlPlane: ControlPlaneProcess | undefined;
  let bridge: McpBridge | undefined;
  let routeDispose: (() => void) | undefined;
  let toolDisposers: (() => void)[] = [];
  let sectionDispose: (() => void) | undefined;
  let lastError: string | undefined;

  const waitForControlPlane = async (timeoutMs: number): Promise<ControlPlaneInfo | undefined> => {
    if (readyState === 'ready' && controlPlane?.info) return controlPlane.info;
    if (readyState === 'failed') return undefined;
    const timeout = new Promise<undefined>((resolve) => {
      const timer = setTimeout(() => resolve(undefined), timeoutMs);
      timer.unref();
    });
    const info = await Promise.race([ready, timeout]);
    return info && controlPlane?.info ? info : undefined;
  };

  const proxy = new ControlPlaneProxy({
    getConnection,
    waitForControlPlane,
    getLastError: () => lastError,
  });

  ctx.effect(() => {
    try {
      const migration = migrateLegacyDataDir({ targetDir: dataDir });
      if (migration.migrated) {
        logger?.info?.(`dsh-ssh-manager: migrated existing data from ${migration.legacyDir} to ${dataDir}`);
      }
      mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    } catch (error) {
      logger?.warn?.(`dsh-ssh-manager: could not prepare data directory ${dataDir}: ${errorText(error)}`);
    }

    routeDispose = ctx.webServer.register({
      kind: 'prefix',
      path: ROUTE_PREFIX,
      handler: proxy.handle,
    });

    if (ctx.systemPrompt) {
      try {
        sectionDispose = ctx.systemPrompt.section(SYSTEM_PROMPT_SECTION);
      } catch (error) {
        logger?.warn?.(`dsh-ssh-manager: failed to register system prompt section: ${errorText(error)}`);
      }
    }

    void (async () => {
      try {
        const control = new ControlPlaneProcess({
          socketPath,
          dataDir,
          onExit: ({ code, signal }) => {
            if (disposed) return;
            readyState = 'failed';
            lastError = `SSH Manager control plane exited (code=${String(code)}, signal=${String(signal)})`;
            logger?.warn?.(`dsh-ssh-manager: ${lastError}`);
          },
        });
        controlPlane = control;
        const info = await control.start();
        if (disposed) {
          await control.stop().catch(() => undefined);
          settleReady(undefined);
          return;
        }

        const mcp = new McpBridge({
          socketPath,
          dataDir,
          onStderr: (text) => {
            const trimmed = text.trim();
            if (trimmed) logger?.debug?.(`dsh-ssh-manager mcp: ${trimmed}`);
          },
        });
        bridge = mcp;
        await mcp.start();
        if (disposed) {
          await mcp.close().catch(() => undefined);
          await control.stop().catch(() => undefined);
          settleReady(undefined);
          return;
        }

        const tools = await mcp.listTools();
        if (disposed) {
          settleReady(undefined);
          return;
        }

        const seen = new Set<string>();
        const disposers: (() => void)[] = [];
        for (const tool of tools) {
          let definition: DshToolDefinition;
          try {
            definition = buildDshTool(tool, mcp);
          } catch (error) {
            logger?.warn?.(`dsh-ssh-manager: skipping invalid tool ${tool.name}: ${errorText(error)}`);
            continue;
          }
          if (seen.has(definition.name)) {
            logger?.warn?.(`dsh-ssh-manager: duplicate tool name ${definition.name}; skipping ${tool.name}`);
            continue;
          }
          seen.add(definition.name);
          try {
            disposers.push(ctx.tools.register(definition));
          } catch (error) {
            logger?.warn?.(`dsh-ssh-manager: failed to register ${definition.name}: ${errorText(error)}`);
          }
        }

        if (disposed) {
          for (const dispose of disposers) dispose();
          settleReady(undefined);
          return;
        }
        toolDisposers = disposers;
        readyState = 'ready';
        settleReady(info);
        logger?.info?.(
          `dsh-ssh-manager ready: ${disposers.length} native tools, control plane at 127.0.0.1:${info.port}`,
        );
      } catch (error) {
        if (disposed) {
          settleReady(undefined);
          return;
        }
        readyState = 'failed';
        lastError = `dsh-ssh-manager failed to start: ${errorText(error)}`;
        logger?.error?.(lastError);
        settleReady(undefined);
        await bridge?.close().catch(() => undefined);
        bridge = undefined;
        await controlPlane?.stop().catch(() => undefined);
        controlPlane = undefined;
      }
    })();

    return () => {
      disposed = true;
      readyState = 'failed';
      settleReady(undefined);
      for (const dispose of toolDisposers) {
        try {
          dispose();
        } catch {
          // A tool disposer may already have run during host teardown.
        }
      }
      toolDisposers = [];
      try {
        routeDispose?.();
      } catch {
        // Ignore already-disposed routes.
      }
      routeDispose = undefined;
      try {
        sectionDispose?.();
      } catch {
        // Ignore already-disposed sections.
      }
      sectionDispose = undefined;
      proxy.abortAll();
      const closingBridge = bridge;
      const closingControl = controlPlane;
      bridge = undefined;
      controlPlane = undefined;
      void (async () => {
        await closingBridge?.close().catch(() => undefined);
        await closingControl?.stop().catch(() => undefined);
      })();
    };
  }, 'dsh-ssh-manager: lifecycle');
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
