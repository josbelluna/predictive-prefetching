import { spawn } from "node:child_process";

export interface Running {
  stop(): Promise<void>;
}

/**
 * Start `command` in its own process group and wait until `readyUrl` answers.
 * `stop` ends the whole group, since pnpm starts the server as a child.
 */
export async function start(name: string, command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; readyUrl: string; timeoutMs?: number }): Promise<Running> {
  const child = spawn(command, args, { cwd: options.cwd, env: options.env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const output: string[] = [];
  const keep = (chunk: Buffer) => {
    output.push(...chunk.toString().split("\n").filter(Boolean));
    output.splice(0, Math.max(0, output.length - 30));
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  let exited = false;
  const exit = new Promise<void>((resolve) =>
    child.on("exit", () => {
      exited = true;
      resolve();
    }),
  );

  const stop = async () => {
    if (exited || child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      return;
    }
    await Promise.race([exit, new Promise((resolve) => setTimeout(resolve, 5000))]);
    if (!exited) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
  };

  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  while (Date.now() < deadline) {
    if (exited) throw new Error(`${name} exited before it was ready:\n${output.join("\n")}`);
    try {
      const res = await fetch(options.readyUrl);
      if (res.status < 500) return { stop };
    } catch {
      // Not listening yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await stop();
  throw new Error(`${name} was not ready at ${options.readyUrl} within ${options.timeoutMs ?? 60_000} ms:\n${output.join("\n")}`);
}

/** Whether something already answers at `url`. */
export async function listening(url: string): Promise<boolean> {
  try {
    await fetch(url);
    return true;
  } catch {
    return false;
  }
}
