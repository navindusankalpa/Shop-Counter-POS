import { z } from 'zod';

export const listAuditSchema = z
  .object({
    limit: z.number().int().min(1).max(200).default(50),
  })
  .strict();

export type ListAuditInput = z.input<typeof listAuditSchema>;

export interface AuditEntry {
  readonly id: number;
  readonly at: string;
  readonly userId: number | null;
  readonly userName: string | null;
  readonly action: string;
  readonly details: Record<string, unknown>;
}
