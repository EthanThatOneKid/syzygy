import { nodeFs, nodeOs, nodePath } from "./builtins.ts";
import {
  bunSubprocessRunner,
  type CodeRunner,
  type HarnessPaths,
  requireBun,
  runHarness,
} from "./code.ts";

/**
 * OS-sandbox runners for the code lane. Each wraps the same harness as
 * `bunSubprocessRunner` (temp directory, stripped environment, 10-second
 * timeout) in an OS sandbox:
 *
 * - Linux, bubblewrap: new user, network, PID, IPC, UTS and cgroup
 *   namespaces. Only /usr (plus /bin, /lib, /lib64, /sbin and
 *   /etc/ld.so.cache) and the Bun binary are mounted, read-only, on a
 *   read-only root. The run's temp directory is the only writable path.
 *   $HOME and the rest of the host filesystem are absent.
 * - macOS, sandbox-exec: network denied and file writes denied outside the
 *   run's temp directory. File reads are NOT confined: candidate code can
 *   read anything the invoking user can.
 *
 * Neither limits CPU or memory beyond the timeout. Windows has no OS-sandbox
 * runner.
 */

/** Which runner `selectCodeRunner` picked. */
export type CodeRunnerKind = "bubblewrap" | "sandbox-exec" | "process";

export interface SelectedCodeRunner {
  runner: CodeRunner;
  kind: CodeRunnerKind;
  /** True for an OS sandbox; false for process isolation only. */
  sandboxed: boolean;
  /** Why this runner was picked, in one sentence. */
  reason: string;
}

export interface SelectCodeRunnerOptions {
  /**
   * Throw instead of falling back to process isolation when no OS sandbox
   * is available.
   */
  requireSandbox?: boolean;
}

/**
 * Pick the strongest code runner this machine supports, and say which.
 * bubblewrap on Linux when `bwrap` is on PATH and can create namespaces;
 * sandbox-exec on macOS; otherwise process isolation (`bunSubprocessRunner`),
 * unless `requireSandbox` is set, in which case it throws.
 *
 * `verifyCode` does not call this: its default stays process isolation.
 * Pass `selectCodeRunner().runner` to opt in.
 */
export function selectCodeRunner(
  options: SelectCodeRunnerOptions = {},
): SelectedCodeRunner {
  requireBun("selectCodeRunner");
  const probe = probeSandbox();
  if (probe.kind === "bubblewrap") {
    return {
      runner: bubblewrapRunner(probe.path),
      kind: "bubblewrap",
      sandboxed: true,
      reason: probe.reason,
    };
  }
  if (probe.kind === "sandbox-exec") {
    return {
      runner: sandboxExecRunner(probe.path),
      kind: "sandbox-exec",
      sandboxed: true,
      reason: probe.reason,
    };
  }
  if (options.requireSandbox) {
    throw new Error(
      `No OS sandbox available for the code lane: ${probe.reason}`,
    );
  }
  return {
    runner: bunSubprocessRunner,
    kind: "process",
    sandboxed: false,
    reason: `${probe.reason} Falling back to process isolation, which does not confine files or network.`,
  };
}

type Probe =
  | { kind: "bubblewrap" | "sandbox-exec"; path: string; reason: string }
  | { kind: "none"; reason: string };

let cachedProbe: Probe | undefined;

/** Detect a working OS sandbox. Cached after the first call. */
function probeSandbox(): Probe {
  cachedProbe ??= detect();
  return cachedProbe;
}

function detect(): Probe {
  if (process.platform === "linux") {
    const { mkdtempSync, realpathSync, rmSync } = nodeFs("selectCodeRunner");
    const { tmpdir } = nodeOs("selectCodeRunner");
    const { join } = nodePath("selectCodeRunner");
    const bwrap = Bun.which("bwrap");
    if (!bwrap)
      return { kind: "none", reason: "bwrap (bubblewrap) is not on PATH." };
    const dir = mkdtempSync(join(tmpdir(), "syzygy-probe-"));
    try {
      const paths = {
        dir: realpathSync(dir),
        file: join(realpathSync(dir), "x"),
      };
      const result = Bun.spawnSync(
        bubblewrapArgs(bwrap, paths, ["--version"]),
        {
          stdout: "ignore",
          stderr: "pipe",
        },
      );
      if (result.exitCode !== 0) {
        const detail = result.stderr.toString().trim();
        return {
          kind: "none",
          reason:
            `bwrap is installed but failed to start a sandbox (${detail || `exit ${result.exitCode}`}); ` +
            "unprivileged user namespaces may be disabled.",
        };
      }
      return {
        kind: "bubblewrap",
        path: bwrap,
        reason: `bubblewrap at ${bwrap}.`,
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  if (process.platform === "darwin") {
    const sandboxExec = Bun.which("sandbox-exec") ?? "/usr/bin/sandbox-exec";
    const result = Bun.spawnSync(
      [
        sandboxExec,
        "-p",
        "(version 1)(allow default)",
        process.execPath,
        "--version",
      ],
      { stdout: "ignore", stderr: "pipe" },
    );
    if (!result.success) {
      return {
        kind: "none",
        reason: `sandbox-exec failed to run (${result.stderr.toString().trim() || `exit ${result.exitCode}`}).`,
      };
    }
    return {
      kind: "sandbox-exec",
      path: sandboxExec,
      reason: `sandbox-exec at ${sandboxExec}.`,
    };
  }
  return {
    kind: "none",
    reason: `No OS sandbox runner exists for ${process.platform}.`,
  };
}

/**
 * Linux runner: Bun inside bubblewrap. See the module comment for what is
 * confined. Requires unprivileged user namespaces.
 */
export function bubblewrapRunner(bwrap = "bwrap"): CodeRunner {
  return (candidate, tests) =>
    runHarness(candidate, tests, (paths) =>
      bubblewrapArgs(bwrap, paths, ["run", paths.file]),
    );
}

function bubblewrapArgs(
  bwrap: string,
  { dir }: HarnessPaths,
  bunArgs: string[],
): string[] {
  const args = [
    bwrap,
    "--unshare-all",
    "--die-with-parent",
    "--new-session",
    "--ro-bind",
    "/usr",
    "/usr",
  ];
  const { lstatSync, readlinkSync } = nodeFs("bubblewrapRunner");
  // Merged-/usr distros make these symlinks into /usr; recreate them as such.
  for (const path of ["/bin", "/sbin", "/lib", "/lib64", "/lib32"]) {
    let stat;
    try {
      stat = lstatSync(path);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) args.push("--symlink", readlinkSync(path), path);
    else args.push("--ro-bind", path, path);
  }
  args.push(
    "--ro-bind-try",
    "/etc/ld.so.cache",
    "/etc/ld.so.cache",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
  );
  // Bun often lives under $HOME (~/.bun/bin). Mount just the binary, at a
  // path outside $HOME, so no part of $HOME appears in the sandbox.
  let bun = bunPath();
  if (!bun.startsWith("/usr/")) {
    args.push("--ro-bind", bun, "/run/syzygy/bun");
    bun = "/run/syzygy/bun";
  }
  // The run's temp dir is the one writable path; then seal the root.
  args.push("--bind", dir, dir, "--remount-ro", "/");
  args.push("--chdir", dir, "--", bun, ...bunArgs);
  return args;
}

/**
 * macOS runner: Bun under sandbox-exec. Denies network and file writes
 * outside the run's temp directory. Does not confine file reads.
 */
export function sandboxExecRunner(
  sandboxExec = "/usr/bin/sandbox-exec",
): CodeRunner {
  return (candidate, tests) =>
    runHarness(candidate, tests, ({ dir, file }) => [
      sandboxExec,
      "-D",
      `RUN_DIR=${dir}`,
      "-p",
      SANDBOX_EXEC_PROFILE,
      process.execPath,
      "run",
      file,
    ]);
}

/** The Bun binary with symlinks resolved, so it can be mounted alone. */
function bunPath(): string {
  return nodeFs("bubblewrapRunner").realpathSync(process.execPath);
}

const SANDBOX_EXEC_PROFILE = `(version 1)
(allow default)
(deny network*)
(deny file-write*)
(allow file-write*
  (subpath (param "RUN_DIR"))
  (literal "/dev/null")
  (literal "/dev/zero")
  (literal "/dev/tty")
  (literal "/dev/dtracehelper")
  (regex #"^/dev/fd/"))
`;
