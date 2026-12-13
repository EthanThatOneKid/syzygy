/**
 * Minimal ambient types for the Bun and Node APIs Syzygy uses, so the
 * project type-checks with zero dependencies (no @types/bun install).
 * Only the surface actually used is declared.
 */
declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  execPath: string;
  platform: string;
  exit(code?: number): never;
  memoryUsage(): { rss: number; heapUsed: number; arrayBuffers: number };
};

interface BunSubprocess {
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill(signal?: string): void;
}

declare const Bun: {
  version: string;
  serve(options: {
    hostname?: string;
    port: number;
    fetch: (request: Request) => Promise<Response> | Response;
  }): { port: number; stop(force?: boolean): void };
  which(command: string): string | null;
  mmap(
    path: string,
    options?: { shared?: boolean; sync?: boolean },
  ): Uint8Array;
  gc(force: boolean): void;
  spawnSync(
    command: string[],
    options?: {
      stdout?: "pipe" | "inherit" | "ignore";
      stderr?: "pipe" | "inherit" | "ignore";
    },
  ): {
    exitCode: number | null;
    success: boolean;
    stderr: { toString(): string };
  };
  spawn(
    command: string[],
    options?: {
      cwd?: string;
      env?: Record<string, string>;
      stdout?: "pipe" | "inherit" | "ignore";
      stderr?: "pipe" | "inherit" | "ignore";
    },
  ): BunSubprocess;
};

declare module "bun:test" {
  interface Test {
    (name: string, fn: () => void | Promise<void>, timeout?: number): void;
    skipIf(condition: boolean): Test;
  }
  export const test: Test;
  export function beforeAll(fn: () => void | Promise<void>): void;
  export function afterAll(fn: () => void | Promise<void>): void;
}

declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function lstatSync(path: string): { isSymbolicLink(): boolean };
  export function mkdtempSync(prefix: string): string;
  export function readlinkSync(path: string): string;
  export function realpathSync(path: string): string;
  export function rmSync(
    path: string,
    options?: { recursive?: boolean; force?: boolean },
  ): void;
}

declare module "node:fs/promises" {
  export function mkdir(
    path: string,
    options?: { recursive?: boolean },
  ): Promise<string | undefined>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function stat(path: string): Promise<{
    isDirectory(): boolean;
    size: number;
  }>;
  export function readFile(path: string, encoding: "utf8"): Promise<string>;
  export function readFile(path: string): Promise<Uint8Array>;
  export function realpath(path: string): Promise<string>;
  export function readdir(
    path: string,
    options: { withFileTypes: true },
  ): Promise<{ name: string; isDirectory(): boolean; isFile(): boolean }[]>;
  export function rm(
    path: string,
    options?: { recursive?: boolean; force?: boolean },
  ): Promise<void>;
  export function writeFile(
    path: string,
    data: string | Uint8Array,
  ): Promise<void>;
}

declare module "node:os" {
  export function homedir(): string;
  export function tmpdir(): string;
}

declare module "node:path" {
  export function join(...parts: string[]): string;
}

interface ImportMeta {
  main: boolean;
}
