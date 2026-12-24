/// <reference types="node" />
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  PURDUE_CAMPUS_CENTER,
  UC_CAMPUS_CENTER,
  campusCenterForEmail,
} from '../lib/campusBias.ts';

describe('campusCenterForEmail', () => {
  it('returns the UC center for uc.edu addresses', () => {
    assert.deepEqual(campusCenterForEmail('student@uc.edu'), UC_CAMPUS_CENTER);
    assert.deepEqual(campusCenterForEmail('STUDENT@UC.EDU'), UC_CAMPUS_CENTER);
    assert.deepEqual(campusCenterForEmail('  student@uc.edu  '), UC_CAMPUS_CENTER);
  });

  it('returns the UC center for UC subdomains', () => {
    assert.deepEqual(campusCenterForEmail('student@mail.uc.edu'), UC_CAMPUS_CENTER);
  });

  it('falls back to Purdue for other schools and bad input', () => {
    assert.deepEqual(campusCenterForEmail('student@purdue.edu'), PURDUE_CAMPUS_CENTER);
    assert.deepEqual(campusCenterForEmail('student@osu.edu'), PURDUE_CAMPUS_CENTER);
    assert.deepEqual(campusCenterForEmail('student@gmail.com'), PURDUE_CAMPUS_CENTER);
    assert.deepEqual(campusCenterForEmail(null), PURDUE_CAMPUS_CENTER);
    assert.deepEqual(campusCenterForEmail(undefined), PURDUE_CAMPUS_CENTER);
    assert.deepEqual(campusCenterForEmail('not-an-email'), PURDUE_CAMPUS_CENTER);
  });

  it('does not match lookalike domains', () => {
    assert.deepEqual(campusCenterForEmail('student@uc.edu.evil.com'), PURDUE_CAMPUS_CENTER);
    assert.deepEqual(campusCenterForEmail('student@notuc.edu'), PURDUE_CAMPUS_CENTER);
  });

  it('keeps the two campus centers distinct and in Ohio/Indiana', () => {
    assert.notDeepEqual(UC_CAMPUS_CENTER, PURDUE_CAMPUS_CENTER);
    assert.ok(UC_CAMPUS_CENTER.latitude > 39 && UC_CAMPUS_CENTER.latitude < 40);
    assert.ok(UC_CAMPUS_CENTER.longitude > -85 && UC_CAMPUS_CENTER.longitude < -84);
  });
});
