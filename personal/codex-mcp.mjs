import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

const timeoutMs = 35_000;

export async function openMcpClient(executable, cwd) {
  const child = spawn(executable || 'codex', ['app-server', '--listen', 'stdio://'], {
    cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let nextId = 1;
  let unavailable;

  function stop(error) {
    unavailable ||= error;
    for (const { reject } of pending.values()) reject(unavailable);
    pending.clear();
  }

  child.once('error', (error) => stop(new Error('Could not start the configured Codex CLI (' + error.code + ').')));
  child.once('exit', () => stop(new Error('Codex app server exited.')));
  child.stdin.on('error', () => stop(new Error('Codex app server input closed.')));
  lines.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.id === undefined) return;
    if (message.method) {
      // Scheduled discovery has no delegated permissions or interactive approval.
      child.stdin.write(JSON.stringify({ id: message.id, error: { code: -32601, message: 'Interactive requests are unavailable.' } }) + '\n');
      return;
    }
    const active = pending.get(message.id);
    if (!active) return;
    pending.delete(message.id);
    if (message.error) active.reject(new Error('Codex rejected ' + active.method + ' (' + message.error.code + ').'));
    else active.resolve(message.result);
  });

  function rpc(method, params) {
    if (unavailable) return Promise.reject(unavailable);
    const id = nextId++;
    let deadline;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject, method });
      deadline = setTimeout(() => {
        pending.delete(id);
        reject(new Error(method + ' timed out.'));
      }, timeoutMs);
      child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    }).finally(() => clearTimeout(deadline));
  }

  function close() {
    stop(new Error('Codex app server connection closed.'));
    lines.close();
    child.stdin.end();
    child.kill();
  }

  try {
    await rpc('initialize', {
      clientInfo: { name: 'career_intelligence', title: 'Career Intelligence', version: '1.0.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    });
    child.stdin.write('{"method":"initialized"}\n');
    const { thread } = await rpc('thread/start', { cwd, ephemeral: true, approvalPolicy: 'never', sandbox: 'read-only' });
    return {
      async status(server) {
        const result = await rpc('mcpServerStatus/list', { threadId: thread.id, serverName: server, detail: 'toolsAndAuthOnly' });
        return result.data?.find((item) => item.name === server);
      },
      call(server, tool, args) {
        return rpc('mcpServer/tool/call', { threadId: thread.id, server, tool, arguments: args });
      },
      close,
    };
  } catch (error) {
    close();
    throw error;
  }
}
