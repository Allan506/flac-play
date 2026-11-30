export interface DailyQuotaStatus {
  used: number;
  limit: number;
  remaining: number;
}

export interface DailyQuota {
  limit: number;
  status(key: string): DailyQuotaStatus;
  consume(key: string): boolean;
}

export function downloadTokenMatches(provided: unknown, expected: string | undefined): boolean;

export function createDailyQuota(options?: {
  limit?: number;
  now?: () => number;
}): DailyQuota;
