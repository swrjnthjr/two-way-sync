import type { FieldStatesMap } from '../db/schema/index';
import type { NormalizedFieldsMap, TrackedFieldValue } from '../shared/schemas';

export interface FieldChangeDiff {
  field: string;
  oldValue: TrackedFieldValue;
  newValue: TrackedFieldValue;
}

export class FieldDiffService {
  /**
   * Computes changed fields by comparing incoming fields against last-synced `field_states`.
   * Omitted keys are ignored; explicit `null` clears on nullable fields are preserved.
   */
  public diffFields(
    existingFieldStates: FieldStatesMap | undefined,
    incomingFields: NormalizedFieldsMap,
  ): FieldChangeDiff[] {
    const diffs: FieldChangeDiff[] = [];
    const current = existingFieldStates ?? {};

    for (const [field, newValue] of Object.entries(incomingFields)) {
      if (newValue === undefined) {
        continue;
      }
      const prevEntry = current[field];
      const oldValue: TrackedFieldValue = prevEntry ? prevEntry.value : null;

      if (!prevEntry || prevEntry.value !== newValue) {
        diffs.push({
          field,
          oldValue,
          newValue,
        });
      }
    }

    return diffs;
  }
}
