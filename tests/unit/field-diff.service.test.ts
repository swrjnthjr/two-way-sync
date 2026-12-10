import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { FieldStatesMap } from '../../src/db/schema/index';
import { FieldDiffService } from '../../src/services/field-diff.service';

describe('FieldDiffService', () => {
  const diffService = new FieldDiffService();

  it('detects only fields whose value differs from last-synced state', () => {
    const existing: FieldStatesMap = {
      name: {
        value: 'Acme Corp',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'salesforce',
        actorId: 'sf-1',
      },
      status: {
        value: 'Active',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'portal',
        actorId: 'portal-1',
      },
    };

    const changes = diffService.diffFields(existing, {
      name: 'Acme Global',
      status: 'Active',
      ownerId: 'portal-1',
    });

    assert.deepEqual(changes, [
      { field: 'name', oldValue: 'Acme Corp', newValue: 'Acme Global' },
      { field: 'ownerId', oldValue: null, newValue: 'portal-1' },
    ]);
  });

  it('ignores omitted fields while treating explicit null as a valid clear on nullable fields', () => {
    const existing: FieldStatesMap = {
      fullName: {
        value: 'Jane Doe',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'salesforce',
        actorId: 'sf-1',
      },
      phone: {
        value: '+1-555-0100',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'salesforce',
        actorId: 'sf-1',
      },
      city: {
        value: 'Austin',
        lastModifiedAt: '2026-12-10T10:00:00.000Z',
        sourceSystem: 'salesforce',
        actorId: 'sf-1',
      },
    };

    const changes = diffService.diffFields(existing, {
      phone: null,
      // city and fullName omitted -> must NOT appear as changed
    });

    assert.deepEqual(changes, [
      { field: 'phone', oldValue: '+1-555-0100', newValue: null },
    ]);
  });
});
