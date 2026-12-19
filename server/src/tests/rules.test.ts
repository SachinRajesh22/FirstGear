import assert from 'node:assert/strict';
import { isLateCancel, validateTestDate, earliestTestDate, llExpiry, buildInvoiceLines, withinOperatingWindow } from '../rules.js';
const now = new Date('2026-12-21T00:00:00Z');
assert.equal(isLateCancel(new Date(now.getTime() + 2 * 3600e3 + 59 * 60e3), now), true, '2h59 is late');
assert.equal(isLateCancel(new Date(now.getTime() + 3 * 3600e3 + 60e3), now), false, '3h01 is fine');
assert.equal(earliestTestDate('2026-01-01'), '2026-01-31');
assert.equal(llExpiry('2026-01-31'), '2026-07-31');
assert.ok(validateTestDate('2026-01-01', '2026-01-30'), 'day 29 rejected');
assert.equal(validateTestDate('2026-01-01', '2026-01-31'), null, 'day 30 allowed');
assert.ok(validateTestDate('2026-01-01', '2026-07-02'), 'after expiry rejected');
const inv = buildInvoiceLines(10500, true, 'Car + Licence');
assert.equal(inv.govt_total, 700); assert.equal(inv.grand_total, 11200); assert.equal(+(inv.school_total + inv.gst_total).toFixed(2), 10500);
assert.equal(withinOperatingWindow(new Date('2026-12-21T00:30:00Z'), new Date('2026-12-21T01:15:00Z')), true);   // 06:00-06:45 IST
assert.equal(withinOperatingWindow(new Date('2026-12-21T00:00:00Z'), new Date('2026-12-21T00:45:00Z')), false);  // 05:30 IST
console.log('rule unit tests passed');
