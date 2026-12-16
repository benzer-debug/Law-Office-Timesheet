/**
 * Unified Payroll & Philippine Timekeeping Engine Tests
 */

import {
  getPhilippineDateString,
  getPhilippineTimeString,
  getPhilippineMonthKey,
  normalizeTimeToHourMinute,
  computeWorkedHours,
  checkPreHolidayEligibility,
  calculateRowPay
} from '../payrollEngine.js';

describe('Payroll Engine — Philippine Timezone Helpers', () => {
  test('formats UTC evening (18:00Z) as next day in Asia/Manila (02:00 +08:00)', () => {
    const utcDate = new Date('2026-12-15T18:00:00Z');
    expect(getPhilippineDateString(utcDate)).toBe('2026-12-16');
    expect(getPhilippineTimeString(utcDate)).toBe('02:00');
    expect(getPhilippineMonthKey(utcDate)).toBe('2026-12');
  });

  test('formats Manila midnight as 00:00 (never 24:00)', () => {
    const manilaMidnightUtc = new Date('2026-12-15T16:00:00Z');
    expect(getPhilippineDateString(manilaMidnightUtc)).toBe('2026-12-16');
    expect(getPhilippineTimeString(manilaMidnightUtc)).toBe('00:00');
  });

  test('normalizes HH:MM:SS to HH:MM', () => {
    expect(normalizeTimeToHourMinute('08:05:42')).toBe('08:05');
    expect(normalizeTimeToHourMinute('invalid')).toBe('');
  });
});

describe('Payroll Engine — Proportional 12:00–13:00 Lunch Overlap', () => {
  test('standard 08:00–17:00 shift deducts full 1.00 hr lunch -> 8.00 net hrs', () => {
    const res = computeWorkedHours('08:00', '17:00');
    expect(res.grossHours).toBe(9);
    expect(res.breakHours).toBe(1);
    expect(res.netHours).toBe(8);
    expect(res.overtimeHours).toBe(0);
    expect(res.requiresOvertimeApproval).toBe(false);
  });

  test('partial lunch overlap 08:00–12:30 deducts 0.50 hr proportionally (no 5-hr cliff)', () => {
    const res = computeWorkedHours('08:00', '12:30');
    expect(res.grossHours).toBe(4.5);
    expect(res.breakHours).toBe(0.5);
    expect(res.netHours).toBe(4);
  });

  test('afternoon shift 13:00–18:30 has 0.00 lunch deduction -> 5.50 net hrs', () => {
    const res = computeWorkedHours('13:00', '18:30');
    expect(res.breakHours).toBe(0);
    expect(res.netHours).toBe(5.5);
  });

  test('overtime shift 08:00–19:00 yields 8.00 regular + 2.00 OT', () => {
    const res = computeWorkedHours('08:00', '19:00');
    expect(res.netHours).toBe(10);
    expect(res.regularHours).toBe(8);
    expect(res.overtimeHours).toBe(2);
    expect(res.requiresOvertimeApproval).toBe(true);
  });

  test('returns zeros when timeOut <= timeIn or invalid', () => {
    expect(computeWorkedHours('17:00', '08:00').netHours).toBe(0);
    expect(computeWorkedHours('', '17:00').netHours).toBe(0);
  });
});

describe('Payroll Engine — Saturday Regular Workday & Sunday Rest Day', () => {
  test('Saturday Present and Saturday Weekend both pay 100% (regular workday)', () => {
    const satPresent = calculateRowPay({
      status: 'Present',
      dayOfWeek: 6,
      timeIn: '08:00',
      timeOut: '17:00',
      dailyRate: 800
    });
    const satWeekend = calculateRowPay({
      status: 'Weekend',
      dayOfWeek: 6,
      timeIn: '08:00',
      timeOut: '17:00',
      dailyRate: 800
    });
    expect(satPresent.amount).toBe(800);
    expect(satWeekend.amount).toBe(800);
    expect(satPresent.countsAsDayWorked).toBe(true);
  });

  test('Sunday worked pays 130% regular and 169% DOLE OT when approved', () => {
    const sunReg = calculateRowPay({
      status: 'Weekend',
      dayOfWeek: 0,
      timeIn: '08:00',
      timeOut: '17:00',
      dailyRate: 800,
      otMultiplier: 1.25
    });
    expect(sunReg.amount).toBe(1040);

    const sunOt = calculateRowPay({
      status: 'Weekend',
      dayOfWeek: 0,
      timeIn: '08:00',
      timeOut: '19:00',
      dailyRate: 800,
      otMultiplier: 1.25,
      overtimeApproved: true
    });
    // 8 * 100 * 1.30 = 1040; 2 * 100 * 1.30 * 1.30 = 338 -> 1378
    expect(sunOt.amount).toBe(1378);
  });

  test('unworked Weekend and Emergency Leave yield 0 hrs/pay and do not count as worked', () => {
    const unworkedWeekend = calculateRowPay({
      status: 'Weekend',
      dayOfWeek: 0,
      timeIn: '',
      timeOut: '',
      dailyRate: 800
    });
    expect(unworkedWeekend.netHours).toBe(0);
    expect(unworkedWeekend.amount).toBe(0);
    expect(unworkedWeekend.countsAsDayWorked).toBe(false);

    const emergency = calculateRowPay({
      status: 'Emergency Leave',
      dayOfWeek: 3,
      timeIn: '',
      timeOut: '',
      dailyRate: 800
    });
    expect(emergency.netHours).toBe(0);
    expect(emergency.amount).toBe(0);
    expect(emergency.countsAsDayWorked).toBe(false);
  });
});

describe('Payroll Engine — Regular & Special Holiday Rules', () => {
  test('Special Holiday worked: 130% if eligible, normal 100% if absent before', () => {
    const eligible = calculateRowPay({
      status: 'Special Holiday',
      dayOfWeek: 4,
      timeIn: '08:00',
      timeOut: '17:00',
      dailyRate: 797,
      holidayEligible: true
    });
    expect(eligible.amount).toBe(1036.1);

    const ineligible = calculateRowPay({
      status: 'Special Holiday',
      dayOfWeek: 4,
      timeIn: '08:00',
      timeOut: '17:00',
      dailyRate: 797,
      holidayEligible: false
    });
    expect(ineligible.amount).toBe(797);
  });

  test('Regular Holiday worked: 200%/260% OT if eligible, 100%/125% OT if absent before', () => {
    const eligible = calculateRowPay({
      status: 'Regular Holiday',
      dayOfWeek: 4,
      timeIn: '08:00',
      timeOut: '18:00',
      dailyRate: 800,
      otMultiplier: 1.25,
      holidayEligible: true,
      overtimeApproved: true
    });
    // 8 * 100 * 2.0 = 1600; 1 * 100 * 2.0 * 1.30 = 260 -> 1860
    expect(eligible.amount).toBe(1860);

    const ineligible = calculateRowPay({
      status: 'Regular Holiday',
      dayOfWeek: 4,
      timeIn: '08:00',
      timeOut: '18:00',
      dailyRate: 800,
      otMultiplier: 1.25,
      holidayEligible: false,
      overtimeApproved: true
    });
    // 8 * 100 * 1.0 = 800; 1 * 100 * 1.0 * 1.25 = 125 -> 925
    expect(ineligible.amount).toBe(925);
  });

  test('Regular Holiday not worked: 100% if eligible, 0 if absent before', () => {
    const eligible = calculateRowPay({
      status: 'Regular Holiday',
      dayOfWeek: 4,
      timeIn: '',
      timeOut: '',
      dailyRate: 797,
      holidayEligible: true
    });
    expect(eligible.netHours).toBe(8);
    expect(eligible.amount).toBe(797);

    const ineligible = calculateRowPay({
      status: 'Regular Holiday',
      dayOfWeek: 4,
      timeIn: '',
      timeOut: '',
      dailyRate: 797,
      holidayEligible: false
    });
    expect(ineligible.netHours).toBe(0);
    expect(ineligible.amount).toBe(0);
    expect(ineligible.countsAsDayWorked).toBe(false);
  });

  test('pre-holiday eligibility checks prior workday, paid leaves, and holiday chains', () => {
    const map = {
      '2026-12-08': { status: 'Present', timeIn: '08:00', timeOut: '17:00' },
      '2026-12-09': { status: 'Regular Holiday', timeIn: '', timeOut: '' },
      '2026-12-10': { status: 'Special Holiday', timeIn: '08:00', timeOut: '17:00' },
      '2026-12-11': { status: 'Absent', timeIn: '', timeOut: '' },
      '2026-12-12': { status: 'Weekend', timeIn: '', timeOut: '' },
      '2026-12-13': { status: 'Weekend', timeIn: '', timeOut: '' }
    };
    const lookup = (d) => map[d] || null;

    // Dec 10 follows unworked Regular Holiday (Dec 09) after Present (Dec 08) -> eligible
    expect(checkPreHolidayEligibility('2026-12-10', lookup)).toBe(true);
    // Dec 14 (Mon) skips Sun & unworked Sat Weekend, sees Fri (11) Absent -> false
    expect(checkPreHolidayEligibility('2026-12-14', lookup)).toBe(false);

    // Paid Sick Leave day before -> eligible
    expect(
      checkPreHolidayEligibility('2026-12-10', (d) =>
        d === '2026-12-09' ? { status: 'Sick Leave', timeIn: '', timeOut: '' } : null
      )
    ).toBe(true);
  });
});
