export const OPERATIONAL_TIMEZONE = 'Asia/Jakarta';
export const WIB_OFFSET_MINUTES = 7 * 60;

const SHIFT_DEFINITIONS = {
  DAY: { name: 'Day Shift', enabledFlag: 'dayShiftEnabled', startHour: 6, endHour: 18, crossesMidnight: false },
  NIGHT: { name: 'Night Shift', enabledFlag: 'nightShiftEnabled', startHour: 18, endHour: 6, crossesMidnight: true },
};

const wibFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: OPERATIONAL_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export function getWibParts(at = new Date()) {
  const parts = Object.fromEntries(
    wibFormatter.formatToParts(new Date(at))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)])
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
  };
}

function pad(value) {
  return String(value).padStart(2, '0');
}

export function formatShiftDate(year, month, day) {
  return `${year}-${pad(month)}-${pad(day)}`;
}

export function shiftDateString(value) {
  if (typeof value === 'string') return value.slice(0, 10);
  const parts = getWibParts(value);
  return formatShiftDate(parts.year, parts.month, parts.day);
}

export function shiftDateValue(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(shiftDateString(value));
  if (!match) throw new Error('Invalid operational shift date');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error('Invalid operational shift date');
  }
  return date;
}

function wibToUtc(year, month, day, hour) {
  return new Date(Date.UTC(year, month - 1, day, hour - WIB_OFFSET_MINUTES / 60));
}

export function getShiftWindow(shiftType, date, at = new Date()) {
  const definition = SHIFT_DEFINITIONS[shiftType];
  if (!definition) throw new Error(`Invalid work shift: ${shiftType}`);

  const parts = getWibParts(at);
  const requested = shiftDateString(date);
  const currentDate = formatShiftDate(parts.year, parts.month, parts.day);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requested)) throw new Error('Invalid operational shift date');

  const [year, month, dayOfMonth] = requested.split('-').map(Number);
  const scheduledStart = wibToUtc(year, month, dayOfMonth, definition.startHour);
  const scheduledEnd = definition.crossesMidnight
    ? wibToUtc(year, month, dayOfMonth + 1, definition.endHour)
    : wibToUtc(year, month, dayOfMonth, definition.endHour);

  if (!Number.isFinite(scheduledStart.getTime()) || !Number.isFinite(scheduledEnd.getTime()) || scheduledEnd <= scheduledStart) {
    throw new Error('Invalid operational shift window');
  }

  return {
    shiftType,
    shiftDate: requested,
    operationalShiftDate: shiftDateValue(requested),
    scheduledStart,
    scheduledEnd,
    currentDate,
  };
}

export function resolveOperationalShift(at = new Date()) {
  const parts = getWibParts(at);
  const currentDate = formatShiftDate(parts.year, parts.month, parts.day);
  if (parts.hour >= 18) {
    return getShiftWindow('NIGHT', currentDate, at);
  }
  if (parts.hour < 6) {
    const previousDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day - 1));
    const previousDateString = formatShiftDate(
      previousDate.getUTCFullYear(),
      previousDate.getUTCMonth() + 1,
      previousDate.getUTCDate()
    );
    return getShiftWindow('NIGHT', previousDateString, at);
  }
  return getShiftWindow('DAY', currentDate, at);
}

export function isWithinShift(window, at = new Date()) {
  const time = new Date(at).getTime();
  return time >= window.scheduledStart.getTime() && time < window.scheduledEnd.getTime();
}

export function isShiftEnabled(configuration, shiftType) {
  const flag = SHIFT_DEFINITIONS[shiftType]?.enabledFlag;
  return Boolean(flag) && configuration?.[flag] === true;
}

export function getWorkShiftOptions(configuration) {
  return Object.entries(SHIFT_DEFINITIONS).map(([value, { name, startHour, endHour }]) => ({
    value,
    label: `${name} (${pad(startHour)}:00–${pad(endHour)}:00 WIB)`,
    disabled: !isShiftEnabled(configuration, value),
  }));
}

export function nextShiftWindow(shiftType, shiftDate, at = new Date()) {
  const current = getShiftWindow(shiftType, shiftDate, at);
  const nextDate = new Date(current.operationalShiftDate);
  nextDate.setUTCDate(nextDate.getUTCDate() + 1);
  return getShiftWindow(
    shiftType,
    formatShiftDate(nextDate.getUTCFullYear(), nextDate.getUTCMonth() + 1, nextDate.getUTCDate()),
    at
  );
}

export function isSameOperationalShift(left, right) {
  return left?.shiftType === right?.shiftType
    && shiftDateString(left?.shiftDate) === shiftDateString(right?.shiftDate);
}
