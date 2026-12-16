/**
 * Repol Law Office — Unified Payroll & Philippine Timekeeping Engine
 *
 * Single source of truth shared across Daily Time Tracking, Monthly Records,
 * Admin Payroll Calendar, Generated Timesheets, and Jest unit tests.
 *
 * Firm Policy Summary:
 * - Timezone: Asia/Manila (Philippine Standard Time, UTC+8, 24-hour h23)
 * - Meal Break: Proportional overlap with 12:00–13:00 window (no 5-hour cliff)
 * - Schedule: Mon–Sat = Regular Workday (100%); Sunday = Designated Rest Day (130%)
 * - Admin Payroll Calendar: Admin configures holidays, custom multipliers,
 *   free days, suspensions, or other Philippine day classifications per date.
 * - Pre-Holiday Attendance Rule:
 *     When enabled for a holiday, absent/unpaid leave on preceding workday ->
 *     normal 100% if worked, 0 if unworked; present/paid leave -> full holiday benefits.
 */

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LUNCH_START_MINUTES = 12 * 60; // 12:00
const LUNCH_END_MINUTES = 13 * 60; // 13:00
const STANDARD_WORK_HOURS = 8;

/**
 * Philippine payroll day classification presets configurable by Admin.
 */
export const PHILIPPINE_CALENDAR_DAY_TYPES = {
  regular_holiday: {
    key: 'regular_holiday',
    label: 'Regular Holiday',
    shortLabel: 'Reg. Holiday',
    workedMultiplier: 2.0,
    unworkedMultiplier: 1.0,
    otMultiplier: 1.3,
    requiresPreHolidayAttendance: true,
    timesheetStatus: 'Regular Holiday',
    badgeTheme: 'crimson'
  },
  special_holiday: {
    key: 'special_holiday',
    label: 'Special Non-Working Holiday',
    shortLabel: 'Special Holiday',
    workedMultiplier: 1.3,
    unworkedMultiplier: 0.0,
    otMultiplier: 1.3,
    requiresPreHolidayAttendance: true,
    timesheetStatus: 'Special Holiday',
    badgeTheme: 'amber'
  },
  special_working: {
    key: 'special_working',
    label: 'Special Working Day',
    shortLabel: 'Special Working',
    workedMultiplier: 1.0,
    unworkedMultiplier: 0.0,
    otMultiplier: 1.25,
    requiresPreHolidayAttendance: false,
    timesheetStatus: 'Present',
    badgeTheme: 'sky'
  },
  double_holiday: {
    key: 'double_holiday',
    label: 'Double Regular Holiday',
    shortLabel: 'Double Holiday',
    workedMultiplier: 3.0,
    unworkedMultiplier: 2.0,
    otMultiplier: 1.3,
    requiresPreHolidayAttendance: true,
    timesheetStatus: 'Double Holiday',
    badgeTheme: 'purple'
  },
  free_day: {
    key: 'free_day',
    label: 'Free Day (Paid Off)',
    shortLabel: 'Free Day',
    workedMultiplier: 1.0,
    unworkedMultiplier: 1.0,
    otMultiplier: 1.25,
    requiresPreHolidayAttendance: false,
    timesheetStatus: 'Free Day',
    badgeTheme: 'emerald'
  },
  rest_day: {
    key: 'rest_day',
    label: 'Designated Rest Day',
    shortLabel: 'Rest Day',
    workedMultiplier: 1.3,
    unworkedMultiplier: 0.0,
    otMultiplier: 1.3,
    requiresPreHolidayAttendance: false,
    timesheetStatus: 'Weekend',
    badgeTheme: 'slate'
  },
  unpaid_suspension: {
    key: 'unpaid_suspension',
    label: 'Work Suspension (Unpaid)',
    shortLabel: 'Suspension',
    workedMultiplier: 1.0,
    unworkedMultiplier: 0.0,
    otMultiplier: 1.25,
    requiresPreHolidayAttendance: false,
    timesheetStatus: 'Work Suspension',
    badgeTheme: 'slate'
  },
  other: {
    key: 'other',
    label: 'Other / Custom Day',
    shortLabel: 'Custom Day',
    workedMultiplier: 1.0,
    unworkedMultiplier: 0.0,
    otMultiplier: 1.25,
    requiresPreHolidayAttendance: false,
    timesheetStatus: 'Custom Day',
    badgeTheme: 'gold'
  }
};

const NON_WORKING_PASSTHROUGH_STATUSES = [
  'Regular Holiday',
  'Special Holiday',
  'Double Holiday',
  'Free Day',
  'Work Suspension',
  'Custom Day'
];

export const EMPLOYEE_LEAVE_TYPES = [
  { value: 'Sick Leave', label: 'Sick Leave (Paid — 100%)', paid: true },
  { value: 'Vacation Leave', label: 'Vacation Leave (Paid — 100%)', paid: true },
  { value: 'Emergency Leave', label: 'Emergency Leave (Unpaid — 0%)', paid: false },
  { value: 'Maternity Leave', label: 'Maternity Leave (Paid — 100%)', paid: true },
  { value: 'Paternity Leave', label: 'Paternity Leave (Paid — 100%)', paid: true },
  { value: 'Bereavement Leave', label: 'Bereavement Leave (Paid — 100%)', paid: true },
  { value: 'Solo Parent Leave', label: 'Solo Parent Leave (Paid — 100%)', paid: true },
  { value: 'Unpaid Leave', label: 'Unpaid Leave (Unpaid — 0%)', paid: false }
];

export const PAID_LEAVE_STATUSES = EMPLOYEE_LEAVE_TYPES
  .filter((item) => item.paid)
  .map((item) => item.value);

export const UNPAID_LEAVE_STATUSES = EMPLOYEE_LEAVE_TYPES
  .filter((item) => !item.paid)
  .map((item) => item.value);

/**
 * Extract YYYY, MM, DD, HH, MM, SS parts in Asia/Manila timezone using Intl API.
 * Avoids broken getTimezoneOffset() math and Chromium midnight "24:00" quirks.
 * @param {Date} [date=new Date()]
 * @returns {Object} Date parts (year, month, day, hour, minute, second)
 */
export function getPhilippineDateParts(date = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });

  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }

  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour === '24' ? '00' : parts.hour,
    minute: parts.minute,
    second: parts.second
  };
}

/**
 * Current date in Asia/Manila as YYYY-MM-DD.
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
export function getPhilippineDateString(date = new Date()) {
  const { year, month, day } = getPhilippineDateParts(date);
  return `${year}-${month}-${day}`;
}

/**
 * Current time in Asia/Manila as HH:MM (24-hour, 00:00–23:59).
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
export function getPhilippineTimeString(date = new Date()) {
  const { hour, minute } = getPhilippineDateParts(date);
  return `${hour}:${minute}`;
}

/**
 * Current month key in Asia/Manila as YYYY-MM.
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
export function getPhilippineMonthKey(date = new Date()) {
  const { year, month } = getPhilippineDateParts(date);
  return `${year}-${month}`;
}

/**
 * Human-readable date string in Asia/Manila (e.g. "Wednesday, December 16, 2026").
 * @param {Date} [date=new Date()]
 * @returns {string}
 */
export function getPhilippineDisplayDate(date = new Date()) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }).format(date);
}

/**
 * Normalize HH:MM or HH:MM:SS string to HH:MM.
 * @param {string} value
 * @returns {string}
 */
export function normalizeTimeToHourMinute(value) {
  if (typeof value !== 'string') {
    return '';
  }
  const match = value.trim().match(/^([01]\d|2[0-3]):([0-5]\d)/);
  return match ? `${match[1]}:${match[2]}` : '';
}

/**
 * Parse HH:MM or HH:MM:SS into minutes since midnight.
 * @param {string} value
 * @returns {number|null}
 */
export function parseTimeToMinutes(value) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (!TIME_PATTERN.test(trimmed)) {
    return null;
  }
  const [hours, minutes] = trimmed.split(':').map(Number);
  return hours * 60 + minutes;
}

/**
 * Round to 2 decimal places safely.
 * @param {number} value
 * @returns {number}
 */
function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

/**
 * Normalize an Admin payroll calendar entry with safe defaults.
 * @param {Object|null} rule
 * @returns {Object|null}
 */
export function normalizeCalendarRule(rule) {
  if (!rule || typeof rule !== 'object') {
    return null;
  }
  const preset = PHILIPPINE_CALENDAR_DAY_TYPES[rule.dayType] || PHILIPPINE_CALENDAR_DAY_TYPES.other;
  const workedRaw = Number(rule.workedMultiplier);
  const unworkedRaw = Number(rule.unworkedMultiplier);
  const otRaw = Number(rule.otMultiplier);

  return {
    date: typeof rule.date === 'string' ? rule.date : '',
    dayType: preset.key,
    label: String(rule.label || preset.label).trim().slice(0, 120),
    workedMultiplier: Number.isFinite(workedRaw) && workedRaw >= 0
      ? round2(workedRaw)
      : preset.workedMultiplier,
    unworkedMultiplier: Number.isFinite(unworkedRaw) && unworkedRaw >= 0
      ? round2(unworkedRaw)
      : preset.unworkedMultiplier,
    otMultiplier: Number.isFinite(otRaw) && otRaw >= 1
      ? round2(otRaw)
      : preset.otMultiplier,
    requiresPreHolidayAttendance: typeof rule.requiresPreHolidayAttendance === 'boolean'
      ? rule.requiresPreHolidayAttendance
      : preset.requiresPreHolidayAttendance,
    timesheetStatus: preset.timesheetStatus,
    notes: typeof rule.notes === 'string' ? rule.notes.trim().slice(0, 300) : ''
  };
}

/**
 * Compute Gregorian Easter Sunday (UTC Date) for a given year.
 * @param {number} year
 * @returns {Date}
 */
function getEasterSundayUTC(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

function formatUtcDate(dateObj) {
  return dateObj.toISOString().slice(0, 10);
}

function shiftUtcDays(dateObj, deltaDays) {
  const shifted = new Date(dateObj.getTime());
  shifted.setUTCDate(shifted.getUTCDate() + deltaDays);
  return shifted;
}

function getLastMondayOfAugust(year) {
  const aug31 = new Date(Date.UTC(year, 7, 31));
  const dow = aug31.getUTCDay();
  const offset = (dow + 6) % 7; // days back to Monday (1)
  return formatUtcDate(shiftUtcDays(aug31, -offset));
}

/**
 * Generate standard Philippine Regular and Special Non-Working Holidays for a year.
 * Automatically merges colliding Regular Holidays (e.g. Araw ng Kagitingan + Holy Week)
 * into a Double Regular Holiday (300% worked / 200% unworked).
 *
 * @param {number} year
 * @returns {Array<Object>}
 */
export function getPhilippineStandardHolidays(year) {
  const safeYear = Number.isInteger(Number(year)) ? Number(year) : new Date().getFullYear();
  const easter = getEasterSundayUTC(safeYear);
  const maundyThursday = formatUtcDate(shiftUtcDays(easter, -3));
  const goodFriday = formatUtcDate(shiftUtcDays(easter, -2));
  const blackSaturday = formatUtcDate(shiftUtcDays(easter, -1));
  const nationalHeroesDay = getLastMondayOfAugust(safeYear);

  const rawEntries = [
    { date: `${safeYear}-01-01`, dayType: 'regular_holiday', label: "New Year's Day" },
    { date: maundyThursday, dayType: 'regular_holiday', label: 'Maundy Thursday' },
    { date: goodFriday, dayType: 'regular_holiday', label: 'Good Friday' },
    { date: blackSaturday, dayType: 'special_holiday', label: 'Black Saturday' },
    { date: `${safeYear}-04-09`, dayType: 'regular_holiday', label: 'Araw ng Kagitingan' },
    { date: `${safeYear}-05-01`, dayType: 'regular_holiday', label: 'Labor Day' },
    { date: `${safeYear}-06-12`, dayType: 'regular_holiday', label: 'Independence Day' },
    { date: `${safeYear}-08-21`, dayType: 'special_holiday', label: 'Ninoy Aquino Day' },
    { date: nationalHeroesDay, dayType: 'regular_holiday', label: 'National Heroes Day' },
    { date: `${safeYear}-11-01`, dayType: 'special_holiday', label: "All Saints' Day" },
    { date: `${safeYear}-11-02`, dayType: 'special_holiday', label: "All Souls' Day" },
    { date: `${safeYear}-11-30`, dayType: 'regular_holiday', label: 'Bonifacio Day' },
    {
      date: `${safeYear}-12-08`,
      dayType: 'special_holiday',
      label: 'Feast of the Immaculate Conception'
    },
    { date: `${safeYear}-12-24`, dayType: 'special_holiday', label: 'Christmas Eve' },
    { date: `${safeYear}-12-25`, dayType: 'regular_holiday', label: 'Christmas Day' },
    { date: `${safeYear}-12-30`, dayType: 'regular_holiday', label: 'Rizal Day' },
    { date: `${safeYear}-12-31`, dayType: 'special_holiday', label: 'Last Day of the Year' }
  ];

  const byDate = new Map();
  rawEntries.forEach((entry) => {
    const preset = PHILIPPINE_CALENDAR_DAY_TYPES[entry.dayType];
    if (byDate.has(entry.date)) {
      const existing = byDate.get(entry.date);
      const bothRegular =
        existing.dayType === 'regular_holiday' && entry.dayType === 'regular_holiday';
      const mergedPreset = bothRegular
        ? PHILIPPINE_CALENDAR_DAY_TYPES.double_holiday
        : PHILIPPINE_CALENDAR_DAY_TYPES.regular_holiday;
      byDate.set(entry.date, {
        date: entry.date,
        dayType: mergedPreset.key,
        label: `${existing.label} & ${entry.label}`,
        workedMultiplier: mergedPreset.workedMultiplier,
        unworkedMultiplier: mergedPreset.unworkedMultiplier,
        otMultiplier: mergedPreset.otMultiplier,
        requiresPreHolidayAttendance: mergedPreset.requiresPreHolidayAttendance,
        notes: `Philippine Official Holiday (${safeYear})`
      });
    } else {
      byDate.set(entry.date, {
        date: entry.date,
        dayType: preset.key,
        label: entry.label,
        workedMultiplier: preset.workedMultiplier,
        unworkedMultiplier: preset.unworkedMultiplier,
        otMultiplier: preset.otMultiplier,
        requiresPreHolidayAttendance: preset.requiresPreHolidayAttendance,
        notes: `Philippine Official Holiday (${safeYear})`
      });
    }
  });

  return Array.from(byDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Compute worked hours with proportional 12:00–13:00 lunch overlap.
 * Unified formula used across Daily Logs, Monthly Records, and Generated Timesheets.
 *
 * @param {string} timeIn - HH:MM or HH:MM:SS
 * @param {string} timeOut - HH:MM or HH:MM:SS
 * @returns {Object} Worked hour breakdown
 */
export function computeWorkedHours(timeIn, timeOut) {
  const startMin = parseTimeToMinutes(timeIn);
  const endMin = parseTimeToMinutes(timeOut);

  if (startMin === null || endMin === null || endMin <= startMin) {
    return {
      grossHours: 0,
      breakHours: 0,
      netHours: 0,
      totalComputedHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      requiresOvertimeApproval: false,
      deductedLunchHours: 0,
      adjustedTimeIn: '',
      adjustedTimeOut: ''
    };
  }

  const grossMinutes = endMin - startMin;
  const lunchOverlapMinutes = Math.max(
    0,
    Math.min(endMin, LUNCH_END_MINUTES) - Math.max(startMin, LUNCH_START_MINUTES)
  );
  const netMinutes = Math.max(0, grossMinutes - lunchOverlapMinutes);

  const grossHours = round2(grossMinutes / 60);
  const breakHours = round2(lunchOverlapMinutes / 60);
  const netHours = round2(netMinutes / 60);
  const regularHours = round2(Math.min(netHours, STANDARD_WORK_HOURS));
  const overtimeHours = round2(Math.max(0, netHours - STANDARD_WORK_HOURS));

  return {
    grossHours,
    breakHours,
    netHours,
    totalComputedHours: netHours,
    regularHours,
    overtimeHours,
    requiresOvertimeApproval: overtimeHours > 0,
    deductedLunchHours: breakHours,
    adjustedTimeIn: normalizeTimeToHourMinute(timeIn),
    adjustedTimeOut: normalizeTimeToHourMinute(timeOut)
  };
}

/**
 * Determine if an employee is eligible for holiday benefits on holidayDateStr
 * based on attendance on the immediately preceding regular working day.
 *
 * Saturday is treated as a regular workday when scheduled/absent; unworked
 * Saturday Weekend entries, Sundays, and successive unworked holidays/free days
 * are stepped over unless worked.
 *
 * @param {string} holidayDateStr - YYYY-MM-DD
 * @param {(dateStr: string) => {status?: string, timeIn?: string, timeOut?: string}|null} lookupDay
 * @returns {boolean}
 */
export function checkPreHolidayEligibility(holidayDateStr, lookupDay) {
  if (typeof holidayDateStr !== 'string' || !DATE_PATTERN.test(holidayDateStr)) {
    return false;
  }

  const [year, month, day] = holidayDateStr.split('-').map(Number);
  const cursor = new Date(Date.UTC(year, month - 1, day));

  for (let steps = 0; steps < 14; steps += 1) {
    cursor.setUTCDate(cursor.getUTCDate() - 1);
    const dayOfWeek = cursor.getUTCDay(); // 0 = Sunday, 6 = Saturday
    const dateStr = cursor.toISOString().slice(0, 10);
    const entry = typeof lookupDay === 'function' ? lookupDay(dateStr) : null;

    if (dayOfWeek === 0) {
      // Designated Rest Day (Sunday): if worked, qualifies; otherwise skip
      if (entry && entry.timeIn && entry.timeOut && entry.status !== 'Absent') {
        return true;
      }
      continue;
    }

    if (!entry) {
      if (dayOfWeek === 6) {
        // No record on Saturday (e.g., 5-day staff outside table): continue to Friday
        continue;
      }
      return false;
    }

    const status = entry.status || '';
    const hasWorkedTime = Boolean(entry.timeIn && entry.timeOut);

    if (status === 'Present') {
      return hasWorkedTime;
    }

    if (status === 'Weekend') {
      if (hasWorkedTime) {
        return true;
      }
      // Unworked Saturday Weekend -> treat as day off and check preceding workday
      if (dayOfWeek === 6) {
        continue;
      }
      return false;
    }

    if (PAID_LEAVE_STATUSES.includes(status)) {
      return true;
    }

    if (NON_WORKING_PASSTHROUGH_STATUSES.includes(status)) {
      if (hasWorkedTime) {
        return true;
      }
      // Successive unworked holiday / free day / suspension -> check preceding workday
      continue;
    }

    if (status === 'Absent' || status === 'No Entry' || UNPAID_LEAVE_STATUSES.includes(status)) {
      return false;
    }

    // Fallback for raw daily log entries without explicit status
    return hasWorkedTime;
  }

  return false;
}

/**
 * Compute daily pay, hours, overtime requirements, and worked-day flag for a single row.
 * Supports Admin-configured calendarRule overrides with custom Philippine multipliers.
 *
 * @param {Object} params
 * @param {string} params.status
 * @param {number} params.dayOfWeek - 0 (Sun) .. 6 (Sat)
 * @param {string} params.timeIn
 * @param {string} params.timeOut
 * @param {number} params.dailyRate
 * @param {number} [params.otMultiplier=1.25]
 * @param {boolean} [params.holidayEligible=false]
 * @param {boolean} [params.overtimeApproved=false]
 * @param {Object|null} [params.calendarRule=null]
 * @returns {Object} Calculated pay breakdown
 */
export function calculateRowPay({
  status,
  dayOfWeek,
  timeIn,
  timeOut,
  dailyRate,
  otMultiplier = 1.25,
  holidayEligible = false,
  overtimeApproved = false,
  calendarRule = null
}) {
  const safeRate = Number.isFinite(Number(dailyRate)) && Number(dailyRate) > 0
    ? Number(dailyRate)
    : 0;
  const safeOt = Number.isFinite(Number(otMultiplier)) && Number(otMultiplier) >= 1
    ? Number(otMultiplier)
    : 1.25;
  const hourlyRate = safeRate / STANDARD_WORK_HOURS;
  const isSundayRestDay = dayOfWeek === 0; // Saturday (6) is a regular workday (100%)
  const hasTime = Boolean(timeIn && timeOut);
  const normalizedRule = normalizeCalendarRule(calendarRule);

  // Admin-configured Payroll Calendar rule ALWAYS supersedes the user's calendar entry
  if (normalizedRule) {
    const applyPremium = normalizedRule.requiresPreHolidayAttendance
      ? Boolean(holidayEligible)
      : true;

    if (!hasTime) {
      const effUnworkedMult = applyPremium ? normalizedRule.unworkedMultiplier : 0;
      const paidHours = effUnworkedMult > 0
        ? Math.min(STANDARD_WORK_HOURS, round2(STANDARD_WORK_HOURS * effUnworkedMult))
        : 0;
      return {
        netHours: paidHours,
        regularHours: paidHours,
        overtimeHours: 0,
        requiresOvertimeApproval: false,
        amount: round2(safeRate * effUnworkedMult),
        countsAsDayWorked: effUnworkedMult > 0
      };
    }

    const hours = computeWorkedHours(timeIn, timeOut);
    const effWorkedMult = applyPremium ? normalizedRule.workedMultiplier : 1.0;
    const effOtMult = applyPremium
      ? Math.max(normalizedRule.otMultiplier || safeOt, 1.0)
      : safeOt;
    let amount = hours.regularHours * hourlyRate * effWorkedMult;
    if (overtimeApproved && hours.overtimeHours > 0) {
      amount += hours.overtimeHours * hourlyRate * effWorkedMult * effOtMult;
    }
    return {
      netHours: hours.netHours,
      regularHours: hours.regularHours,
      overtimeHours: hours.overtimeHours,
      requiresOvertimeApproval: hours.requiresOvertimeApproval,
      amount: round2(amount),
      countsAsDayWorked: hours.netHours > 0
    };
  }

  // No input from user, Absent, or Unpaid Leave -> 0 hours, 0 pay, not counted in timesheet
  if (
    status === 'No Entry' ||
    status === 'Absent' ||
    UNPAID_LEAVE_STATUSES.includes(status)
  ) {
    return {
      netHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      requiresOvertimeApproval: false,
      amount: 0,
      countsAsDayWorked: false
    };
  }

  if (PAID_LEAVE_STATUSES.includes(status)) {
    return {
      netHours: STANDARD_WORK_HOURS,
      regularHours: STANDARD_WORK_HOURS,
      overtimeHours: 0,
      requiresOvertimeApproval: false,
      amount: round2(safeRate),
      countsAsDayWorked: true
    };
  }

  if (status === 'Double Holiday') {
    return calculateRowPay({
      status,
      dayOfWeek,
      timeIn,
      timeOut,
      dailyRate,
      otMultiplier,
      holidayEligible,
      overtimeApproved,
      calendarRule: PHILIPPINE_CALENDAR_DAY_TYPES.double_holiday
    });
  }

  if (status === 'Free Day') {
    return calculateRowPay({
      status,
      dayOfWeek,
      timeIn,
      timeOut,
      dailyRate,
      otMultiplier,
      holidayEligible,
      overtimeApproved,
      calendarRule: PHILIPPINE_CALENDAR_DAY_TYPES.free_day
    });
  }

  if (status === 'Work Suspension') {
    return calculateRowPay({
      status,
      dayOfWeek,
      timeIn,
      timeOut,
      dailyRate,
      otMultiplier,
      holidayEligible,
      overtimeApproved,
      calendarRule: PHILIPPINE_CALENDAR_DAY_TYPES.unpaid_suspension
    });
  }

  if (status === 'Regular Holiday') {
    if (!hasTime) {
      return {
        netHours: holidayEligible ? STANDARD_WORK_HOURS : 0,
        regularHours: holidayEligible ? STANDARD_WORK_HOURS : 0,
        overtimeHours: 0,
        requiresOvertimeApproval: false,
        amount: holidayEligible ? round2(safeRate) : 0,
        countsAsDayWorked: Boolean(holidayEligible)
      };
    }

    const hours = computeWorkedHours(timeIn, timeOut);
    const dayMult = holidayEligible ? 2.0 : 1.0;
    const effectiveOtMult = holidayEligible ? Math.max(safeOt, 1.3) : safeOt;
    let amount = hours.regularHours * hourlyRate * dayMult;
    if (overtimeApproved && hours.overtimeHours > 0) {
      amount += hours.overtimeHours * hourlyRate * dayMult * effectiveOtMult;
    }
    return {
      netHours: hours.netHours,
      regularHours: hours.regularHours,
      overtimeHours: hours.overtimeHours,
      requiresOvertimeApproval: hours.requiresOvertimeApproval,
      amount: round2(amount),
      countsAsDayWorked: hours.netHours > 0
    };
  }

  if (status === 'Special Holiday') {
    if (!hasTime) {
      return {
        netHours: 0,
        regularHours: 0,
        overtimeHours: 0,
        requiresOvertimeApproval: false,
        amount: 0,
        countsAsDayWorked: false
      };
    }

    const hours = computeWorkedHours(timeIn, timeOut);
    const dayMult = holidayEligible ? 1.3 : 1.0;
    const effectiveOtMult = holidayEligible ? Math.max(safeOt, 1.3) : safeOt;
    let amount = hours.regularHours * hourlyRate * dayMult;
    if (overtimeApproved && hours.overtimeHours > 0) {
      amount += hours.overtimeHours * hourlyRate * dayMult * effectiveOtMult;
    }
    return {
      netHours: hours.netHours,
      regularHours: hours.regularHours,
      overtimeHours: hours.overtimeHours,
      requiresOvertimeApproval: hours.requiresOvertimeApproval,
      amount: round2(amount),
      countsAsDayWorked: hours.netHours > 0
    };
  }

  // Present, Weekend, or Custom Day without rule:
  // Saturday (6) = 100% regular workday; Sunday (0) = 130% designated rest day
  if (!hasTime) {
    return {
      netHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      requiresOvertimeApproval: false,
      amount: 0,
      countsAsDayWorked: false
    };
  }

  const hours = computeWorkedHours(timeIn, timeOut);
  const dayMult = isSundayRestDay ? 1.3 : 1.0;
  const effectiveOtMult = isSundayRestDay ? Math.max(safeOt, 1.3) : safeOt;
  let amount = hours.regularHours * hourlyRate * dayMult;
  if (overtimeApproved && hours.overtimeHours > 0) {
    amount += hours.overtimeHours * hourlyRate * dayMult * effectiveOtMult;
  }

  return {
    netHours: hours.netHours,
    regularHours: hours.regularHours,
    overtimeHours: hours.overtimeHours,
    requiresOvertimeApproval: hours.requiresOvertimeApproval,
    amount: round2(amount),
    countsAsDayWorked: hours.netHours > 0
  };
}

export default {
  PHILIPPINE_CALENDAR_DAY_TYPES,
  EMPLOYEE_LEAVE_TYPES,
  PAID_LEAVE_STATUSES,
  UNPAID_LEAVE_STATUSES,
  getPhilippineDateParts,
  getPhilippineDateString,
  getPhilippineTimeString,
  getPhilippineMonthKey,
  getPhilippineDisplayDate,
  normalizeTimeToHourMinute,
  parseTimeToMinutes,
  normalizeCalendarRule,
  getPhilippineStandardHolidays,
  computeWorkedHours,
  checkPreHolidayEligibility,
  calculateRowPay
};
