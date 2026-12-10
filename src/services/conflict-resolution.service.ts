import type { FieldStateEntry } from '../db/schema/index';

export type ConflictOutcome = 'accepted' | 'conflict_won' | 'conflict_lost_superseded';

export interface ConflictDecision {
  action: 'accept' | 'keep_existing' | 'ignore_stale';
  outcome: ConflictOutcome;
  needsConvergenceWriteback: boolean;
}

export class ConflictResolutionService {
  /**
   * Deterministic Last-Write-Wins (LWW) using source modification timestamps.
   * Exact timestamp ties between Salesforce and Portal are awarded to Salesforce CRM.
   * Same-system older/equal timestamps are rejected as stale out-of-order updates.
   */
  public resolveField(
    existing: FieldStateEntry | undefined,
    incomingModifiedAtIso: string,
    incomingSource: 'salesforce' | 'portal',
  ): ConflictDecision {
    if (!existing) {
      return {
        action: 'accept',
        outcome: 'accepted',
        needsConvergenceWriteback: false,
      };
    }

    const incomingMs = Date.parse(incomingModifiedAtIso);
    const existingMs = Date.parse(existing.lastModifiedAt);

    if (existing.sourceSystem === incomingSource) {
      if (incomingMs <= existingMs) {
        return {
          action: 'ignore_stale',
          outcome: 'conflict_lost_superseded',
          needsConvergenceWriteback: false,
        };
      }
      return {
        action: 'accept',
        outcome: 'accepted',
        needsConvergenceWriteback: false,
      };
    }

    if (incomingSource === 'salesforce') {
      if (incomingMs >= existingMs) {
        return {
          action: 'accept',
          outcome: 'conflict_won',
          needsConvergenceWriteback: false,
        };
      }
      return {
        action: 'keep_existing',
        outcome: 'conflict_lost_superseded',
        needsConvergenceWriteback: true,
      };
    }

    // incomingSource === 'portal' vs existing 'salesforce' or 'sync_convergence'
    if (incomingMs > existingMs) {
      return {
        action: 'accept',
        outcome: 'conflict_won',
        needsConvergenceWriteback: false,
      };
    }

    return {
      action: 'keep_existing',
      outcome: 'conflict_lost_superseded',
      needsConvergenceWriteback: false,
    };
  }
}
