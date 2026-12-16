/**
 * Repol Law Office — Unified Payroll & Philippine Timekeeping Engine
 *
 * Single source of truth shared across Daily Time Tracking, Monthly Records,
 * Generated Timesheets, and Jest unit tests.
 *
 * Firm Policy Summary:
 * - Timezone: Asia/Manila (Philippine Standard Time, UTC+8, 24-hour h23)
 * - Meal Break: Proportional overlap with 12:00–13:00 window (no 5-hour cliff)
 * - Schedule: Mon–Sat = Regular Workday (100%); Sunday = Designated Rest Day (130%)
 * - Overtime (DOLE Labor Code):
 *     Ordinary Day / Ineligible Holiday: base * otMultiplier (default 1.25x)
 *     Sunday Rest Day / Eligible Special Holiday: 1.30 * max(otMultiplier, 1.30) = 169%
 *     Eligible Regular Holiday: 2.00 * max(otMultiplier, 1.30) = 260%
 * - Pre-Holiday Attendance Rule:
 *     Absent / unpaid leave before holiday -> normal 100% if worked, 0 if unworked
 *     Present / worked rest day / paid leave on preceding workday -> full holiday benefits
 */

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const LUNCH_START_MINUTES = 12 * 60; // 12:00
const LUNCH_END_MINUTES = 13 * 60; // 13:00
const STANDARD_WORK_HOURS = 8;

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
 * Compute worked hours with proportional 12:00–13:00 lunch overlap.
 * Unified formula used across Daily Logs, Monthly Records, and Generated Timesheets.
 *
 * @param {string} timeIn - HH:MM or HH:MM:SS
 * @param {string} timeOut - HH:MM or HH:MM:SS
 * @returns {{
 *   grossHours: number,
 *   breakHours: number,
 *   netHours: number,
 *   totalComputedHours: number,
 *   regularHours: number,
 *   overtimeHours: number,
 *   requiresOvertimeApproval: boolean,
 *   deductedLunchHours: number,
 *   adjustedTimeIn: string,
 *   adjustedTimeOut: string
 * }}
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
 * Saturday Weekend entries and Sundays are skipped unless worked.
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

    if (status === 'Sick Leave' || status === 'Vacation Leave') {
      return true;
    }

    if (status === 'Regular Holiday' || status === 'Special Holiday') {
      if (hasWorkedTime) {
        return true;
      }
      // Successive unworked holiday -> walk back to preceding regular workday
      continue;
    }

    if (status === 'Absent' || status === 'Emergency Leave') {
      return false;
    }

    // Fallback for raw daily log entries without explicit status
    return hasWorkedTime;
  }

  return false;
}

/**
 * Compute daily pay, hours, overtime requirements, and worked-day flag for a single row.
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
 * @returns {{
 *   netHours: number,
 *   regularHours: number,
 *   overtimeHours: number,
 *   requiresOvertimeApproval: boolean,
 *   amount: number,
 *   countsAsDayWorked: boolean
 * }}
 */
export function calculateRowPay({
  status,
  dayOfWeek,
  timeIn,
  timeOut,
  dailyRate,
  otMultiplier = 1.25,
  holidayEligible = false,
  overtimeApproved = false
}) {
  const safeRate = Number.isFinite(Number(dailyRate)) && Number(dailyRate) > 0
    ? Number(dailyRate)
    : 0;
  const safeOt = Number.isFinite(Number(otMultiplier)) && Number(otMultiplier) >= 1
    ? Number(otMultiplier)
    : 1.25;
  const hourlyRate = safeRate / STANDARD_WORK_HOURS;
  const isSundayRestDay = dayOfWeek === 0; // Saturday (6) is a regular workday (100%)

  if (status === 'Absent' || status === 'Emergency Leave') {
    return {
      netHours: 0,
      regularHours: 0,
      overtimeHours: 0,
      requiresOvertimeApproval: false,
      amount: 0,
      countsAsDayWorked: false
    };
  }

  if (status === 'Sick Leave' || status === 'Vacation Leave') {
    return {
      netHours: STANDARD_WORK_HOURS,
      regularHours: STANDARD_WORK_HOURS,
      overtimeHours: 0,
      requiresOvertimeApproval: false,
      amount: round2(safeRate),
      countsAsDayWorked: true
    };
  }

  const hasTime = Boolean(timeIn && timeOut);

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

  // Present or Weekend:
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
  getPhilippineDateParts,
  getPhilippineDateString,
  getPhilippineTimeString,
  getPhilippineMonthKey,
  getPhilippineDisplayDate,
  normalizeTimeToHourMinute,
  parseTimeToMinutes,
  computeWorkedHours,
  checkPreHolidayEligibility,
  calculateRowPay
};
