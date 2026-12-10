import { FrameworkError } from './framework-error.js';

export interface RunRecoveryIssue {
  file: string;
  code: string;
}

/** Only a known corrupt record can be excluded from a recovery projection. */
export async function readRecoveryRecord<T>(file: string, corruptCode: string,
  issues: RunRecoveryIssue[], read: () => Promise<T>): Promise<T | null> {
  try { return await read(); }
  catch (error) {
    if (!(error instanceof FrameworkError) || error.data.code !== corruptCode) throw error;
    issues.push({ file, code: corruptCode });
    return null;
  }
}
