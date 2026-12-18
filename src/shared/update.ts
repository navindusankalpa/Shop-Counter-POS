import { z } from 'zod';

export const POLICY_URL =
  'https://github.com/navindusankalpa/Shop-Counter-POS/releases/latest/download/policy.json';
export const RELEASES_URL = 'https://github.com/navindusankalpa/Shop-Counter-POS/releases';

const PLAIN_VERSION = /^\d+\.\d+\.\d+$/;

export function isPlainVersion(value: string): boolean {
  return PLAIN_VERSION.test(value);
}

/** Compares x.y.z versions. Negative when a is older, positive when newer, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  if (!isPlainVersion(a) || !isPlainVersion(b)) {
    throw new RangeError('Versions must look like 1.2.3.');
  }
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0);
    if (difference !== 0) {
      return difference;
    }
  }
  return 0;
}

export const policySchema = z.object({
  minimumSafeVersion: z.string().regex(PLAIN_VERSION, 'minimumSafeVersion must look like 1.2.3.'),
});
export type UpdatePolicy = z.infer<typeof policySchema>;

/** The policy file from the latest release. Anything that does not match is ignored. */
export function parsePolicy(body: unknown): UpdatePolicy | null {
  const parsed = policySchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

export type UpdateState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'downloading'
  | 'ready'
  | 'installing'
  | 'offline'
  | 'error';

export const updateChoiceSchema = z
  .object({
    choice: z.enum(['install-at-day-close', 'later', 'skip']),
  })
  .strict();
export type UpdateChoice = z.infer<typeof updateChoiceSchema>['choice'];

export interface UpdateStatus {
  readonly currentVersion: string;
  readonly state: UpdateState;
  /** The version the Owner should be told about, or null when nothing needs showing. */
  readonly availableVersion: string | null;
  /** True when the installed version is below the policy's minimumSafeVersion. */
  readonly security: boolean;
  readonly minimumSafeVersion: string | null;
  readonly skippedVersion: string | null;
  readonly installAtDayClose: boolean;
  readonly canSkip: boolean;
  readonly lastCheckedAt: string | null;
  readonly message: string | null;
}
