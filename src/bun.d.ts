/**
 * Minimal ambient types for the Bun and Node APIs Syzygy uses, so the
 * project type-checks with zero dependencies (no @types/bun install).
 * Only the surface actually used is declared.
 */
declare const process: {
  argv: string[];
  env: Record<string, string | undefined>;
  execPath: string;
  exit(code?: number): never;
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
    port: number;
    fetch: (request: Request) => Promise<Response> | Response;
  }): { port: number; stop(): void };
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
  export function test(name: string, fn: () => void | Promise<void>): void;
}

declare module "node:fs/promises" {
  export function mkdtemp(prefix: string): Promise<string>;
  export function readFile(path: string, encoding: "utf8"): Promise<string>;
  export function readFile(path: string): Promise<Uint8Array>;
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
  export function tmpdir(): string;
}

declare module "node:path" {
  export function join(...parts: string[]): string;
}

interface ImportMeta {
  main: boolean;
}
