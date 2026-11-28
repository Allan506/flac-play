export interface VerifiedCopy {
  platform: string;
  songid: string;
  time?: number;
  sign?: string;
  format?: string;
  bitrate?: string;
  cutoffHz?: number;
  at?: number;
}

export interface CopyRequest {
  platform?: string;
  songid?: string;
  expectedDurationSeconds?: number;
}

export function copyKey(input: CopyRequest): string;
export function rememberVerifiedCopy(input: CopyRequest, copia: VerifiedCopy): void;
export function recallVerifiedCopy(input: CopyRequest, ahora?: number): VerifiedCopy | null;
export function forgetVerifiedCopy(input: CopyRequest): void;
export function clearVerifiedCopies(): void;
export const VERIFIED_TTL_MS: number;
