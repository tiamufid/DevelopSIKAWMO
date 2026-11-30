// Field yang tercetak di lembar PTW Pertamina (depan).
// Disimpan di kolom gas_measurement supaya tidak perlu migrasi skema.

export function requiredPtwDocumentKeys(workType, activities) {
  const keys = new Set(workType ? ['ra', 'jsa'] : []);
  if (['COLD_WORK', 'COLD_WORK_BREAKING', 'HOT_WORK_FLAME', 'HOT_WORK_SPARK'].includes(workType)) keys.add('workProcedure');
  if (workType === 'COLD_WORK_BREAKING' || workType === 'HOT_WORK_FLAME') keys.add('swc');
  if (workType === 'HOT_WORK_FLAME') keys.add('icc');
  if (workType === 'HOT_WORK_SPARK' && Array.isArray(activities)) {
    if (activities.includes('live_electrical')) keys.add('icc');
    if (activities.some((item) => ['working_at_height', 'critical_lift', 'ground_disturbance'].includes(item))) keys.add('swc');
  }
  return keys;
}

export const CRITICAL_ACTIVITIES = [
  { key: "working_at_height", label: "Working at height" },
  { key: "critical_lift", label: "Critical lift" },
  { key: "ground_disturbance", label: "Ground disturbance" },
  { key: "diving_operation", label: "Diving operation" },
  { key: "live_electrical", label: "Working with live/high risk electrical" },
  { key: "radioactive", label: "Pekerjaan radioaktif" },
  { key: "abrasive_blasting", label: "Abrasive blasting" },
  { key: "over_the_side", label: "Over the side work" },
  { key: "pressurized_system", label: "Working on pressurized system" },
  { key: "explosive", label: "Bekerja dgn peledak" },
  { key: "other", label: "Lain-lain (sebutkan)" },
];

export const GAS_TYPES = [
  { key: "lel", label: "LEL" },
  { key: "o2", label: "O₂" },
  { key: "h2s", label: "H₂S" },
  { key: "co", label: "CO" },
  { key: "voc", label: "VOC" },
  { key: "benzene", label: "Benzene" },
  { key: "so2", label: "SO₂" },
  { key: "co2", label: "CO₂" },
];

export const DOC_LEFT = [
  { key: "ra", label: "Risk Assessment (RA)", placeholder: "Nomor dokumen RA" },
  { key: "jsa", label: "JSA", placeholder: "Nomor dokumen JSA" },
  { key: "icc", label: "ICC", placeholder: "Nomor ICC" },
  { key: "csep", label: "CSEP", placeholder: "Nomor CSEP" },
  { key: "sdiSldkb", label: "SDS/LDKB", placeholder: "Nomor SDS/LDKB" },
  { key: "swc", label: "SWC", placeholder: "Nomor SWC" },
  { key: "other", label: "Lain-lain", placeholder: "Nomor dokumen lain" },
];

export const DOC_RIGHT = [
  { key: "workProcedure", label: "Prosedur kerja", placeholder: "Nomor prosedur kerja" },
  { key: "excavationCert", label: "Excavation certificate", placeholder: "Nomor excavation certificate" },
  { key: "liftingPlan", label: "Lifting plan", placeholder: "Nomor lifting plan" },
  { key: "rp3k", label: "RP3K", placeholder: "Nomor RP3K" },
  { key: "gasTestRecord", label: "Gas test record", placeholder: "Nomor gas test record" },
  { key: "dispensasi", label: "Persetujuan dispensasi", placeholder: "Nomor persetujuan dispensasi" },
];

export const DOCUMENT_TYPES = [...DOC_LEFT, ...DOC_RIGHT];

export function normalizeOtherDocumentEntries(document) {
  const entries = Array.isArray(document?.entries) && document.entries.length > 0
    ? document.entries
    : [{ description: document?.description, number: document?.number }];

  return entries.map((entry) => ({
    description: String(entry?.description || ""),
    number: String(entry?.number || ""),
  }));
}

export function emptyGasMeasurement() {
  return {
    initial: false,
    continuous: false,
    periodic: false,
    periodicInterval: "",
    gases: { lel: false, o2: false, h2s: false, co: false, voc: false, benzene: false, so2: false, co2: false },
    otherGas: "",
    criticalActivities: [],
    criticalOther: "",
    remoteMode: null,
  };
}

export function normalizeGasMeasurement(raw) {
  const defaults = emptyGasMeasurement();
  if (!raw) return defaults;
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return {
      ...defaults,
      ...parsed,
      gases: { ...defaults.gases, ...(parsed.gases || {}) },
      otherGas: parsed.otherGas || "",
      criticalActivities: Array.isArray(parsed.criticalActivities) ? parsed.criticalActivities : [],
      criticalOther: parsed.criticalOther || "",
      remoteMode: parsed.remoteMode === true ? true : parsed.remoteMode === false ? false : null,
    };
  } catch {
    return defaults;
  }
}

export function durationText(start, end) {
  if (!start || !end) return "";
  const ms = new Date(end) - new Date(start);
  if (!Number.isFinite(ms) || ms <= 0) return "";
  const days = Math.floor(ms / 86400000);
  const hours = Math.floor((ms % 86400000) / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  return [days && `${days} hari`, hours && `${hours} jam`, minutes && `${minutes} menit`].filter(Boolean).join(" ") || "< 1 menit";
}

export function workScheduleWibInput(value) {
  if (!value) return "";
  return new Date(new Date(value).getTime() + 7 * 3600000).toISOString().slice(0, 23).replace(/\.000$/, "");
}

export function workScheduleWibDate(value) {
  return new Date(typeof value === "string" && value.includes("T") ? `${value}+07:00` : NaN);
}

export function hasExplicitWorkTime(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value);
}
