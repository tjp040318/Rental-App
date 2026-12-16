import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCents, toDate, statusFromDates } from '../src/model.ts';
import { parseCsv } from '../src/csv.ts';

test('toCents handles report-style money', () => {
  assert.equal(toCents('1,600.00'), 160000);
  assert.equal(toCents('$1,450.5'), 145050);
  assert.equal(toCents('(50.00)'), -5000);
  assert.equal(toCents('-12.34'), -1234);
  assert.equal(toCents(19.99), 1999);
  assert.equal(toCents(''), undefined);
  assert.equal(toCents('n/a'), undefined);
});

test('toDate accepts the formats exports use', () => {
  assert.equal(toDate('2026-03-01'), '2026-03-01');
  assert.equal(toDate('2026-09-01 00:00:00'), '2026-09-01');
  assert.equal(toDate('3/1/2026'), '2026-03-01');
  assert.equal(toDate('0000-00-00'), undefined);
  assert.equal(toDate('soon'), undefined);
});

test('lease status falls back to dates', () => {
  assert.equal(statusFromDates('2027-01-01', '2027-12-31', '2026-12-16'), 'future');
  assert.equal(statusFromDates('2025-01-01', '2025-12-31', '2026-12-16'), 'past');
  assert.equal(statusFromDates('2026-01-01', '2026-12-31', '2026-12-16'), 'current');
  assert.equal(statusFromDates(undefined, undefined, '2026-12-16'), 'unknown');
});

test('parseCsv handles quotes, commas, newlines and BOM', () => {
  const rows = parseCsv('﻿a,b,c\r\n1,"2,000","say ""hi""\nthere"\n\n4,5,6\n');
  assert.deepEqual(rows, [{ a: '1', b: '2,000', c: 'say "hi"\nthere' }, { a: '4', b: '5', c: '6' }]);
});
