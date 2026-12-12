import type { ChildProcess } from 'node:child_process';

export function smokeArguments(args: string[]): { restart: boolean; tarball?: string };
export function restartState(state: unknown, projectId: string, live: boolean): object;
export function waitForPersistedDraft<T>(
  read: () => T | undefined, expected: object, projectId: string, checkRunning: () => void,
  attempts?: number, pause?: () => Promise<unknown>,
): Promise<T>;
export function assertRecoveryLogs(stdout: string, stderr: string): void;
export function demoBanner(stdout: string, stateFile: string): boolean;
export function assertPortReleased(port: number): Promise<void>;
export function startRestartOffice(args: string[], env: NodeJS.ProcessEnv, stateFile: string, logPrefix: string): {
  child: ChildProcess;
  checkRunning(): void;
  ready(): boolean;
  stop(): Promise<void>;
  cleanup(): Promise<void>;
};
