// Aditya: GSTIN check-digit tests — the validator gates company GSTINs and later invoice validation.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidGstin } from '../src/utils/gstin.js';

test('accepts a GSTIN with a correct check digit', () => {
  assert.equal(isValidGstin('27AAPFU0939F1ZV'), true);
});

test('rejects a wrong check digit, bad format and non-strings', () => {
  assert.equal(isValidGstin('27AAPFU0939F1ZW'), false);
  assert.equal(isValidGstin('27aapfu0939f1zv'), false);
  assert.equal(isValidGstin('27AAPFU0939F1Z'), false);
  assert.equal(isValidGstin(null), false);
});
