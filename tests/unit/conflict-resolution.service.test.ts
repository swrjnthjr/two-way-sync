import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ConflictResolutionService } from '../../src/services/conflict-resolution.service';

describe('ConflictResolutionService (LWW with Salesforce tie-breaker)', () => {
  const service = new ConflictResolutionService();

  it('accepts incoming field when no prior state exists', () => {
    const decision = service.resolveField(
      undefined,
      '2026-12-10T10:00:00.000Z',
      'portal',
    );
    assert.deepEqual(decision, {
      action: 'accept',
      outcome: 'accepted',
      needsConvergenceWriteback: false,
    });
  });

  it('lets newer Portal edit win over older Salesforce edit', () => {
    const decision = service.resolveField(
      {
        value: 'Active',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'salesforce',
        actorId: 'sf-1',
      },
      '2026-12-10T10:00:05.000Z',
      'portal',
    );
    assert.equal(decision.action, 'accept');
    assert.equal(decision.outcome, 'conflict_won');
  });

  it('keeps newer Portal edit and requests convergence write-back when older Salesforce edit arrives', () => {
    const decision = service.resolveField(
      {
        value: 'Inactive',
        lastModifiedAt: '2026-12-10T10:00:10.000Z',
        sourceSystem: 'portal',
        actorId: 'portal-1',
      },
      '2026-12-10T10:00:05.000Z',
      'salesforce',
    );
    assert.deepEqual(decision, {
      action: 'keep_existing',
      outcome: 'conflict_lost_superseded',
      needsConvergenceWriteback: true,
    });
  });

  it('gives exact timestamp ties to Salesforce CRM', () => {
    const ts = '2026-12-10T10:00:10.000Z';

    const sfIncoming = service.resolveField(
      {
        value: 'PortalVal',
        lastModifiedAt: ts,
        sourceSystem: 'portal',
        actorId: 'portal-1',
      },
      ts,
      'salesforce',
    );
    assert.equal(sfIncoming.action, 'accept');
    assert.equal(sfIncoming.outcome, 'conflict_won');

    const portalIncoming = service.resolveField(
      {
        value: 'SalesforceVal',
        lastModifiedAt: ts,
        sourceSystem: 'salesforce',
        actorId: 'sf-1',
      },
      ts,
      'portal',
    );
    assert.equal(portalIncoming.action, 'keep_existing');
    assert.equal(portalIncoming.outcome, 'conflict_lost_superseded');
    assert.equal(portalIncoming.needsConvergenceWriteback, false);
  });
});
