import { type CodeRunner } from "./code.ts";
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
export declare function selectCodeRunner(options?: SelectCodeRunnerOptions): SelectedCodeRunner;
/**
 * Linux runner: Bun inside bubblewrap. See the module comment for what is
 * confined. Requires unprivileged user namespaces.
 */
export declare function bubblewrapRunner(bwrap?: string): CodeRunner;
/**
 * macOS runner: Bun under sandbox-exec. Denies network and file writes
 * outside the run's temp directory. Does not confine file reads.
 */
export declare function sandboxExecRunner(sandboxExec?: string): CodeRunner;
