// Checks a mapped record before it is stored. Bad records are logged, not stored.
import type { CanonicalRecord } from './model.ts';

export function validate(r: CanonicalRecord): string[] {
  const issues: string[] = [];
  if (!r.id) issues.push('missing id');
  if (!r.source?.externalId) issues.push('missing source.externalId');
  switch (r.entity) {
    case 'property':
      if (!r.name) issues.push('property has no name');
      break;
    case 'unit':
      if (!r.propertyId) issues.push('unit has no property');
      if (!r.name) issues.push('unit has no name');
      break;
    case 'resident':
      if (!r.fullName) issues.push('resident has no name');
      break;
    case 'lease':
      if (!r.unitId) issues.push('lease has no unit');
      if (!r.propertyId) issues.push('lease has no property');
      if (r.startDate && r.endDate && r.endDate < r.startDate) issues.push('lease ends before it starts');
      break;
    case 'ledger_entry':
      if (!r.leaseId) issues.push('ledger entry has no lease');
      if (!r.date) issues.push('ledger entry has no date');
      if (typeof r.amountCents !== 'number' || Number.isNaN(r.amountCents)) issues.push('ledger entry has no amount');
      break;
    case 'work_order':
      if (!r.propertyId) issues.push('work order has no property');
      if (!r.title) issues.push('work order has no title');
      break;
  }
  return issues;
}
