import { prisma } from '@/lib/prisma';
import ExcelJS from 'exceljs';
import { permitScopeWhere, requireApiUser } from '@/lib/apiSecurity';
import { runPermitScheduler } from '@/lib/operationalShiftService';
import { LIFECYCLE_LABELS, OPERATIONAL_LABELS, PROGRESS_LABELS, displayLabel, formatCumulativeProgress, } from '@/lib/permitDisplay';

const WORK_TYPE_NAMES = {
  COLD_WORK: 'General Work (CW)',
  COLD_WORK_BREAKING: 'Breaking Containment (BC)',
  HOT_WORK_SPARK: 'Critical Work (SP)',
  HOT_WORK_FLAME: 'Hot Work (HW)',
};

const STATUS_LABELS = {
  DRAFT: 'Draft',
  SUBMITTED: 'Submitted',
  PENDING_PTWC: 'Pending PTWC Review',
  PENDING_AA_APPROVAL: 'Pending AA Approval',
  PENDING_SC_APPROVAL: 'Pending SC Approval',
  AA_APPROVED: 'AA Approved',
  FULLY_APPROVED: 'Fully Approved',
  ACTIVE: 'Active',
  REJECTED_BY_AA: 'Rejected by AA',
  REJECTED_BY_SC: 'Rejected by SC',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
  CLOSED: 'Closed',
};

// New time slots: Day (4 slots) + Night (4 slots)
const TIME_SLOTS = [
  { label: '06-09', col: 15, start: 6,  end: 9,  night: false },
  { label: '09-12', col: 16, start: 9,  end: 12, night: false },
  { label: '12-15', col: 17, start: 12, end: 15, night: false },
  { label: '15-18', col: 18, start: 15, end: 18, night: false },
  { label: '18-21', col: 19, start: 18, end: 21, night: true  },
  { label: '21-00', col: 20, start: 21, end: 24, night: true  },
  { label: '00-03', col: 21, start: 0,  end: 3,  night: true  },
  { label: '03-06', col: 22, start: 3,  end: 6,  night: true  },
];

function parseDocs(relatedDocuments) {
  try {
    return typeof relatedDocuments === 'string'
      ? JSON.parse(relatedDocuments)
      : (relatedDocuments || {});
  } catch {
    return {};
  }
}

function isChecked(docs, ...keys) {
  return keys.some((k) => docs[k]?.checked);
}

function docNumber(docs, ...keys) {
  for (const k of keys) {
    if (docs[k]?.checked && docs[k]?.number) return docs[k].number;
  }
  return '';
}

// Dates (local midnight) on which the permit is active, capped to avoid explosion
function activeDates(startDate, endDate, cap = 62) {
  const dates = [];
  const d = new Date(startDate);
  d.setHours(0, 0, 0, 0);
  const end = new Date(endDate);
  end.setHours(0, 0, 0, 0);
  while (d <= end && dates.length < cap) {
    dates.push(new Date(d));
    d.setDate(d.getDate() + 1);
  }
  return dates;
}

// Which time slots are touched by the permit on the given calendar date
function slotsOnDate(permit, date) {
  const dayStart = new Date(date);
  dayStart.setHours(0, 0, 0, 0);
  const dayEnd = new Date(dayStart);
  dayEnd.setDate(dayEnd.getDate() + 1);

  const winStart = new Date(Math.max(dayStart.getTime(), new Date(permit.startDate).getTime()));
  const winEnd = new Date(Math.min(dayEnd.getTime(), new Date(permit.endDate).getTime()));
  if (winStart >= winEnd) return [];

  const marked = [];
  for (const slot of TIME_SLOTS) {
    let s, e;
    if (slot.label === '00-03' || slot.label === '03-06') {
      // early morning next calendar day
      s = new Date(dayStart); s.setHours(slot.start, 0, 0, 0);
      e = new Date(dayStart); e.setHours(slot.end, 0, 0, 0);
    } else if (slot.label === '21-00') {
      s = new Date(dayStart); s.setHours(21, 0, 0, 0);
      e = new Date(dayStart); e.setDate(e.getDate() + 1); e.setHours(0, 0, 0, 0);
    } else {
      s = new Date(dayStart); s.setHours(slot.start, 0, 0, 0);
      e = new Date(dayStart); e.setHours(slot.end, 0, 0, 0);
    }
    if (s < winEnd && e > winStart) marked.push(slot.label);
  }
  return marked;
}

function formatSheetName(date) {
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${String(date.getDate()).padStart(2, '0')}-${months[date.getMonth()]}-${date.getFullYear()}`;
}

function formatHeaderDate(date) {
  const months = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
  return `${date.getDate()} ${months[date.getMonth()]} ${date.getFullYear()}`;
}

const HEADER_STYLE = {
  font: { bold: true, size: 10 },
  alignment: { horizontal: 'center', vertical: 'middle', wrapText: true },
  border: {
    top: { style: 'thin' }, left: { style: 'thin' },
    bottom: { style: 'thin' }, right: { style: 'thin' },
  },
};

const DATA_STYLE = {
  font: { size: 10 },
  alignment: { vertical: 'top', wrapText: true },
  border: {
    top: { style: 'thin' }, left: { style: 'thin' },
    bottom: { style: 'thin' }, right: { style: 'thin' },
  },
};

// Apply header style to a cell
function applyHeader(cell, value, extraStyle = {}) {
  cell.value = value;
  cell.font = { ...HEADER_STYLE.font, ...(extraStyle.font || {}) };
  cell.alignment = { ...HEADER_STYLE.alignment, ...(extraStyle.alignment || {}) };
  cell.border = HEADER_STYLE.border;
  if (extraStyle.fill) cell.fill = extraStyle.fill;
}

function mergeHeader(ws, c1, r1, c2, r2, text, extraStyle = {}) {
  if (c1 !== c2 || r1 !== r2) ws.mergeCells(r1, c1, r2, c2);
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      ws.getCell(r, c).border = HEADER_STYLE.border;
    }
  }
  applyHeader(ws.getCell(r1, c1), text, extraStyle);
}

function buildSheet(ws, date, permits, exportDate = new Date()) {
  // ── Column layout (39 columns) ───────────────────────────────────────────────
  // A(1):  No.
  // B(2):  DATE (start date)
  // C(3):  WORK DURATIONS
  // D(4):  PERMIT END DATE
  // E(5):  STATUS PROGRES PERMIT
  // F(6):  WORK DESCRIPTION
  // G(7):  STEP OF JOB
  // H(8):  LOCATION (area)
  // I(9):  AREA (zone/facility)
  // J(10): NEW PTW?
  // K(11): RE-ISSUED PTW?
  // L(12): RE-ISSUED EXTENSION PTW?
  // M(13): WORK PROGRESS
  // N(14): DISPENSASI
  // O-V(15-22): PTW TYPE & TIME FRAME (Day: 06-09..15-18 | Night: 18-21..03-06)
  // W(23): spacer
  // X-AD(24-30): PERMIT PACK AVAILABILITY (Izin Kerja, CSEP, RA, JSA, ICC, Prosedur Pekerjaan, OTHER)
  // AE(31): spacer
  // AF(32): SIMOPs? (Y/N)
  // AG(33): If YES, identify related task
  // AH(34): COMPATIBLE? (Y/N)
  // AI(35): spacer
  // AJ(36): PA (nama)
  // AK(37): AA (nama)
  // AL(38): AAA (nama)
  // AM(39): SC / Site Controller (nama)
  const lastCol = 39;

  // ── Column widths ────────────────────────────────────────────────────────────
  ws.columns = [
    { width: 5  }, // A  No.
    { width: 10 }, // B  DATE
    { width: 12 }, // C  WORK DURATIONS
    { width: 12 }, // D  PERMIT END DATE
    { width: 24 }, // E  STATUS PROGRES PERMIT
    { width: 38 }, // F  WORK DESCRIPTION
    { width: 35 }, // G  STEP OF JOB
    { width: 14 }, // H  LOCATION
    { width: 7  }, // I  AREA
    { width: 8  }, // J  NEW PTW?
    { width: 10 }, // K  RE-ISSUED PTW?
    { width: 14 }, // L  RE-ISSUED EXTENSION
    { width: 16 }, // M  WORK PROGRESS
    { width: 20 }, // N  DISPENSASI
    { width: 7  }, // O  06-09
    { width: 7  }, // P  09-12
    { width: 7  }, // Q  12-15
    { width: 7  }, // R  15-18
    { width: 7  }, // S  18-21
    { width: 7  }, // T  21-00
    { width: 7  }, // U  00-03
    { width: 7  }, // V  03-06
    { width: 2  }, // W  spacer
    { width: 20 }, // X  Izin Kerja
    { width: 10 }, // Y  CSEP
    { width: 20 }, // Z  RA
    { width: 20 }, // AA JSA
    { width: 20 }, // AB ICC
    { width: 25 }, // AC Prosedur Pekerjaan
    { width: 20 }, // AD OTHER
    { width: 2  }, // AE spacer
    { width: 12 }, // AF SIMOPs?
    { width: 20 }, // AG If YES
    { width: 12 }, // AH COMPATIBLE?
    { width: 2  }, // AI spacer
    { width: 15 }, // AJ PA
    { width: 15 }, // AK AA
    { width: 15 }, // AL AAA
    { width: 15 }, // AM SC (Site Controller)
  ];

  // ── Row 1-2: Title ───────────────────────────────────────────────────────────
  ws.mergeCells(1, 1, 2, lastCol);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = 'WORK PLANNING & SCHEDULING FORM';
  titleCell.font = { bold: true, size: 16 };
  titleCell.alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 22;
  ws.getRow(2).height = 22;

  // ── Row 3: DATE (tanggal penarikan data) / SC ────────────────────────────────
  ws.mergeCells(3, 1, 3, 5);
  ws.getCell(3, 1).value = `DATE: ${formatHeaderDate(exportDate)}`;
  ws.getCell(3, 1).font = { bold: true, size: 10 };
  ws.mergeCells(3, 6, 3, 14);
  ws.getCell(3, 6).value = 'SC : Site Controller';
  ws.getCell(3, 6).font = { bold: true, size: 10 };
  ws.getRow(3).height = 18;

  // ── Row 4: Header level 1 (group labels) ─────────────────────────────────────
  mergeHeader(ws, 1,  4, 1,  6, 'No.');
  mergeHeader(ws, 2,  4, 2,  6, 'DATE');
  mergeHeader(ws, 3,  4, 3,  6, 'WORK DURATIONS');
  mergeHeader(ws, 4,  4, 4,  6, 'PERMIT END DATE');
  mergeHeader(ws, 5,  4, 5,  6, 'STATUS\nPROGRES\nPERMIT');
  mergeHeader(ws, 6,  4, 6,  6, 'WORK DESCRIPTION');
  mergeHeader(ws, 7,  4, 7,  6, 'STEP OF JOB');
  mergeHeader(ws, 8,  4, 8,  6, 'LOCATION\n(ORF, East, West, LSB)');
  mergeHeader(ws, 9,  4, 9,  6, 'AREA');
  mergeHeader(ws, 10, 4, 14, 4, 'REMARKS');
  mergeHeader(ws, 15, 4, 22, 4, 'PTW TYPE & TIME FRAME');
  mergeHeader(ws, 23, 4, 23, 6, ''); // spacer
  mergeHeader(ws, 24, 4, 30, 4, 'PERMIT PACK AVAILABILITY\n(To be reviewed & approved by SC)');
  mergeHeader(ws, 31, 4, 31, 6, ''); // spacer
  mergeHeader(ws, 32, 4, 32, 6, 'SIMOPs? (Y/N)');
  mergeHeader(ws, 33, 4, 33, 6, 'If YES, identify related task');
  mergeHeader(ws, 34, 4, 34, 6, 'COMPATIBLE? (Y/N)');
  mergeHeader(ws, 35, 4, 35, 6, ''); // spacer
  mergeHeader(ws, 36, 4, 39, 4, 'Nama');
  ws.getRow(4).height = 36;

  // ── Row 5-6: Header level 2 & 3 (merged 5..6 for columns without time slots) ─
  mergeHeader(ws, 10, 5, 10, 6, 'NEW PTW?');
  mergeHeader(ws, 11, 5, 11, 6, 'RE-ISSUED PTW?');
  mergeHeader(ws, 12, 5, 12, 6, 'RE-ISSUED EXTENSION PTW?');
  mergeHeader(ws, 13, 5, 13, 6, 'WORK\nPROGRESS');
  mergeHeader(ws, 14, 5, 14, 6, 'DISPENSASI (INHIBIT, DEFEATED, DOWNGRADED)? (Y/N)');
  mergeHeader(ws, 15, 5, 18, 5, 'Day');
  mergeHeader(ws, 19, 5, 22, 5, 'Night');
  mergeHeader(ws, 24, 5, 24, 6, 'Izin Kerja');
  mergeHeader(ws, 25, 5, 25, 6, 'CSEP');
  mergeHeader(ws, 26, 5, 26, 6, 'RA');
  mergeHeader(ws, 27, 5, 27, 6, 'JSA');
  mergeHeader(ws, 28, 5, 28, 6, 'ICC');
  mergeHeader(ws, 29, 5, 29, 6, 'Prosedur Pekerjaan');
  mergeHeader(ws, 30, 5, 30, 6, 'OTHER');
  mergeHeader(ws, 36, 5, 36, 6, 'PA');
  mergeHeader(ws, 37, 5, 37, 6, 'AA');
  mergeHeader(ws, 38, 5, 38, 6, 'AAA');
  mergeHeader(ws, 39, 5, 39, 6, 'SC');
  ws.getRow(5).height = 28;

  // ── Row 6: Time-slot sub-headers (only cols 15..22) ──────────────────────────
  for (const slot of TIME_SLOTS) {
    mergeHeader(ws, slot.col, 6, slot.col, 6, slot.label);
  }
  ws.getRow(6).height = 24;

  // ── Row 7: empty separator ───────────────────────────────────────────────────
  ws.getRow(7).height = 6;

  // ── Data rows starting at row 8 ──────────────────────────────────────────────
  const slotColMap = {};
  for (const slot of TIME_SLOTS) slotColMap[slot.label] = slot.col;

  let row = 8;
  permits.forEach((permit, idx) => {
    const docs = parseDocs(permit.relatedDocuments);
    const marked = slotsOnDate(permit, date);

    // Format dates
    const startDateStr = permit.startDate
      ? new Date(permit.startDate).toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' })
      : '';
    const endDateStr = permit.endDate
      ? new Date(permit.endDate).toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' })
      : '';

    // Work duration in days
    let durationStr = '';
    if (permit.startDate && permit.endDate) {
      const diffMs = new Date(permit.endDate) - new Date(permit.startDate);
      const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
      durationStr = diffDays > 0 ? `${diffDays} Hari` : '1 Hari';
    }

    // Split location: permit.areaName -> LOCATION, permit.workLocation or zone -> AREA
    const location = permit.areaName || '';
    const area = permit.workLocation || permit.zone || '';

    // Document numbers
    const izinKerja = permit.permitNumber || '';
    const csepNum = isChecked(docs, 'csep', 'confineSpace') ? docNumber(docs, 'csep', 'confineSpace') : '';
    const raNum = isChecked(docs, 'ra', 'l2ra') ? docNumber(docs, 'ra', 'l2ra') : '';
    const jsaNum = isChecked(docs, 'jsa') ? docNumber(docs, 'jsa') : '';
    const iccNum = isChecked(docs, 'icc') ? docNumber(docs, 'icc') : '';
    const workProcedureNum = isChecked(docs, 'workProcedure', 'tkiTko') ? docNumber(docs, 'workProcedure', 'tkiTko') : '';
    const otherDocs = isChecked(docs, 'other', 'swc', 'rp3k', 'dispensasi', 'gasTestRecord', 'sdiSldkb', 'liftingPlan', 'excavationCert')
      ? [
          docs.other?.checked ? (docs.other?.number || docs.other?.description || '') : '',
          docs.swc?.checked ? `SWC ${docs.swc?.number || ''}`.trim() : '',
          docs.rp3k?.checked ? `RP3K ${docs.rp3k?.number || ''}`.trim() : '',
          docs.dispensasi?.checked ? `Dispensasi ${docs.dispensasi?.number || ''}`.trim() : '',
          docs.liftingPlan?.checked ? `Lifting Plan ${docs.liftingPlan?.number || ''}`.trim() : '',
          docs.excavationCert?.checked ? `Excavation ${docs.excavationCert?.number || ''}`.trim() : '',
          docs.gasTestRecord?.checked ? `Gas Test ${docs.gasTestRecord?.number || ''}`.trim() : '',
          docs.sdiSldkb?.checked ? `SDI ${docs.sdiSldkb?.number || ''}`.trim() : '',
        ].filter(Boolean).join(', ')
      : '';

    const values = {
      1:  idx + 1,
      2:  startDateStr,
      3:  durationStr,
      4:  endDateStr,
      5: [
        `Lifecycle: ${displayLabel(LIFECYCLE_LABELS, permit.lifecycleStatus)}`,
        `Operational: ${displayLabel(OPERATIONAL_LABELS, permit.shiftOperationalStatus)}`,
        STATUS_LABELS[permit.status] || permit.status || '',
      ].filter(Boolean).join('\n'),
      6:  permit.workDescription || '',
      7:  '', // STEP OF JOB — not stored in system, left blank for manual entry
      8:  location,
      9:  area,
      10: '',  // NEW PTW? — blank for manual
      11: '',  // RE-ISSUED PTW?
      12: '',  // RE-ISSUED EXTENSION
      13: `${permit.workProgress || displayLabel(PROGRESS_LABELS, permit.workProgressStatus)} (${formatCumulativeProgress(permit.progressPercentage)})${permit.workShift ? ` · ${permit.workShift}` : ''}`,
      14: docs.dispensasi?.checked ? 'Y' : '',
      // cols 15-22: time slots (filled below)
      23: '',
      24: izinKerja,
      25: csepNum,
      26: raNum,
      27: jsaNum,
      28: iccNum,
      29: workProcedureNum,
      30: otherDocs,
      31: '',
      32: 'NO',  // SIMOPs default
      33: '',
      34: 'N/A', // COMPATIBLE default
      35: '',
      36: permit.performingAuthority || '',
      37: permit.areaAuthority || '',
      38: '',  // AAA — not stored in system
      39: permit.siteControllerName || '',
    };

    // Fill time slot columns
    for (const slotLabel of marked) {
      const col = slotColMap[slotLabel];
      if (col) values[col] = 'X';
    }

    for (let col = 1; col <= lastCol; col++) {
      const cell = ws.getCell(row, col);
      cell.value = values[col] ?? '';
      const isCenterCol = col === 1 || col === 5 || (col >= 10 && col <= 23) || col === 31 || col === 32 || col === 34 || col === 35;
      Object.assign(cell, {
        font: DATA_STYLE.font,
        border: DATA_STYLE.border,
        alignment: { ...DATA_STYLE.alignment, horizontal: isCenterCol ? 'center' : 'left' },
      });
    }
    ws.getRow(row).height = 40;
    row++;
  });

  // ── Empty filler rows ────────────────────────────────────────────────────────
  const minDataRows = 5;
  const fillUntil = Math.max(row, 8 + minDataRows);
  for (; row < fillUntil; row++) {
    for (let col = 1; col <= lastCol; col++) {
      const cell = ws.getCell(row, col);
      cell.value = '';
      Object.assign(cell, { font: DATA_STYLE.font, border: DATA_STYLE.border });
    }
    ws.getRow(row).height = 40;
  }

  // ── Autofilter ───────────────────────────────────────────────────────────────
  ws.autoFilter = {
    from: { row: 6, column: 1 },
    to: { row: row - 1, column: lastCol },
  };

  // ── Summary section ──────────────────────────────────────────────────────────
  row += 1;
  const summaryTypes = [
    { key: 'HW',  match: (p) => p.workType === 'HOT_WORK_FLAME',    label: 'Hot Work (HW)' },
    { key: 'CW',  match: (p) => p.workType === 'COLD_WORK',         label: 'General Work (CW)' },
    { key: 'SP',  match: (p) => p.workType === 'HOT_WORK_SPARK',    label: 'Critical Work (SP)' },
    { key: 'BC',  match: (p) => p.workType === 'COLD_WORK_BREAKING', label: 'Breaking Containment (BC)' },
    { key: 'CSE', match: (p) => isChecked(parseDocs(p.relatedDocuments), 'confineSpace', 'csep'), label: 'Confined Space (CSE)' },
  ];

  ws.getCell(row, 6).value = 'Type PTW';
  ws.getCell(row, 6).font = { bold: true, size: 10 };
  ws.getCell(row, 6).alignment = { horizontal: 'center' };
  ws.getCell(row, 15).value = 'OPEN';
  ws.getCell(row, 15).font = { bold: true, size: 10 };
  ws.getCell(row, 15).alignment = { horizontal: 'center' };
  ws.getCell(row, 16).value = 'SUSPEND';
  ws.getCell(row, 16).font = { bold: true, size: 10 };
  ws.getCell(row, 16).alignment = { horizontal: 'center' };
  row++;

  let total = 0;
  for (const t of summaryTypes) {
    const count = permits.filter(t.match).length;
    total += t.key === 'CSE' ? 0 : count;
    ws.getCell(row, 6).value = `${t.key} - ${t.label}`;
    ws.getCell(row, 6).font = { size: 10 };
    ws.getCell(row, 15).value = count;
    ws.getCell(row, 15).font = { size: 10 };
    ws.getCell(row, 15).alignment = { horizontal: 'center' };
    row++;
  }
  ws.getCell(row, 6).value = 'Total';
  ws.getCell(row, 6).font = { bold: true, size: 10 };
  ws.getCell(row, 15).value = total;
  ws.getCell(row, 15).font = { bold: true, size: 10 };
  ws.getCell(row, 15).alignment = { horizontal: 'center' };
}

// GET - Export permit planning to Excel (WORK PLANNING & SCHEDULING FORM layout)
export async function GET(request) {
  try {
    const auth = await requireApiUser(request, ['PTWC', 'ADMIN']);
    if (auth.response) return auth.response;

    await runPermitScheduler(prisma);

    const { searchParams } = new URL(request.url);
    const status = searchParams.get('status');
    const zone = searchParams.get('zone');
    const area = searchParams.get('area') || searchParams.get('areaName');

    const where = permitScopeWhere(auth.user);
    if (status) where.status = status;
    if (zone) where.zone = zone;
    if (area && area !== 'all') where.areaName = area;

    const permits = await prisma.permitPlanning.findMany({
      where: Object.keys(where).length > 0 ? where : undefined,
      include: {
        user: { select: { name: true } },
      },
      orderBy: [{ areaName: 'asc' }, { startDate: 'asc' }],
    });

    // Group permits by calendar date
    const byDate = new Map();
    for (const permit of permits) {
      for (const d of activeDates(permit.startDate, permit.endDate)) {
        const key = formatSheetName(d);
        if (!byDate.has(key)) byDate.set(key, { date: d, permits: [] });
        byDate.get(key).permits.push(permit);
      }
    }

    if (byDate.size === 0) {
      return Response.json({
        success: false,
        message: 'Tidak ada permit untuk di-export dengan filter ini',
      }, { status: 404 });
    }

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'SIKA - Sistem Izin Kerja Selamat';

    const exportDate = new Date();
    const sorted = [...byDate.values()].sort((a, b) => a.date - b.date);
    for (const { date, permits: dayPermits } of sorted) {
      const ws = workbook.addWorksheet(formatSheetName(date));
      buildSheet(ws, date, dayPermits, exportDate);
    }

    const buffer = await workbook.xlsx.writeBuffer();

    const areaPart = area && area !== 'all' ? `-${area}` : '';
    const filename = `Work-Planning-Scheduling${areaPart}-${new Date().toISOString().slice(0, 10)}.xlsx`;

    return new Response(buffer, {
      status: 200,
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    });
  } catch (error) {
    console.error('Error exporting permit planning:', error);

    return Response.json({
      success: false,
      message: 'Failed to export permit planning',
    }, { status: 500 });
  }
}
