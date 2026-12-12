import chalk from 'chalk';

import { formatTerminalLogLine } from './terminalMessages.js';

let logsSuppressed = false;

export const setLogsSuppressed = (suppressed: boolean): void => {
  logsSuppressed = suppressed;
};

export const logDebug = (message: string) => {
  if (logsSuppressed) {
    return;
  }
  if (process.env.DEBUG === 'true' || process.env.DEBUG === '1') {
    console.error(chalk.gray(formatTerminalLogLine('debug', message)));
  }
};

export const logInfo = (message: string) => {
  if (logsSuppressed) {
    return;
  }
  console.error(chalk.blue(formatTerminalLogLine('info', message)));
};

export const logWarn = (message: string) => {
  if (logsSuppressed) {
    return;
  }
  console.warn(chalk.yellow(formatTerminalLogLine('warning', message)));
};

export class CLIError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CLIError';
  }
}

export const formatError = (error: unknown): string => {
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === 'string') {
    return error;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
};
