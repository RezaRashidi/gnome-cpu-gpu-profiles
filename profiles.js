export const EPP_VALUES = [
  'power',
  'balance_power',
  'balance_performance',
  'performance',
  'default',
];

export const GPU_PROFILE_VALUES = [
  'power_saving',
  'base',
];

export const FONT_WEIGHT_OPTIONS = [
  {label: '300 · Light', value: '300'},
  {label: '400 · Regular', value: '400'},
  {label: '500 · Medium', value: '500'},
  {label: '600 · SemiBold', value: '600'},
  {label: '700 · Bold', value: '700'},
  {label: '800 · ExtraBold', value: '800'},
];

export const RAM_FORMAT_OPTIONS = [
  {label: 'Percentage (RAM 25%)', value: 'pct'},
  {label: 'Used GiB (RAM 8.0G)', value: 'gb'},
  {label: 'Used + % (8.0G · 25%)', value: 'both'},
];

export const DEFAULT_PROFILES = [
  {
    id: 'silent-fan',
    name: 'Silent (Low Heat)',
    minMhz: 400,
    maxMhz: 1500,
    turbo: false,
    epp: 'power',
    raplW: 10,
    gpuMaxMhz: 900,
    gpuProfile: 'power_saving',
  },
  {
    id: 'cool-work',
    name: 'Cool Balanced',
    minMhz: 400,
    maxMhz: 2200,
    turbo: false,
    epp: 'balance_power',
    raplW: 15,
    gpuMaxMhz: 1200,
    gpuProfile: 'power_saving',
  },
  {
    id: 'full-boost',
    name: 'Full Boost',
    minMhz: 400,
    maxMhz: 4800,
    turbo: true,
    epp: 'balance_performance',
    raplW: 0,
    gpuMaxMhz: 0,
    gpuProfile: 'base',
  },
];

function clampInt(val, min, max, fallback) {
  const n = Number.parseInt(val, 10);
  if (Number.isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeHexColor(raw, fallback = '#ffffff') {
  const s = String(raw || '').trim();
  return /^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s) ? s.toLowerCase() : fallback;
}

export function sanitizeFontFamily(raw) {
  return String(raw || '')
    .replace(/["';{}\n\r<>]/g, '')
    .trim()
    .slice(0, 80);
}

export function sanitizeFontSize(raw, fallback = 12) {
  return clampInt(raw, 8, 28, fallback);
}

export function sanitizeFontWeight(raw, fallback = '600') {
  const s = String(raw || '').trim();
  return FONT_WEIGHT_OPTIONS.some(o => o.value === s) ? s : fallback;
}

export function sanitizeRamFormat(raw, fallback = 'pct') {
  const s = String(raw || '').trim();
  return RAM_FORMAT_OPTIONS.some(o => o.value === s) ? s : fallback;
}

export function sanitizePanelMinWidth(raw, fallback = 180) {
  return clampInt(raw, 60, 450, fallback);
}

export function normalizeProfile(raw, idx = 0) {
  const minMhz = clampInt(raw?.minMhz, 400, 4000, 400);
  const maxMhz = clampInt(raw?.maxMhz, minMhz, 7000, Math.max(minMhz, 2200));
  const epp = EPP_VALUES.includes(raw?.epp) ? raw.epp : 'balance_power';
  const raplW = clampInt(raw?.raplW, 0, 120, 0);
  const gpuMaxMhzRaw = clampInt(raw?.gpuMaxMhz, 0, 4000, 0);
  const gpuMaxMhz = gpuMaxMhzRaw === 0 ? 0 : Math.max(100, gpuMaxMhzRaw);
  const gpuProfile = GPU_PROFILE_VALUES.includes(raw?.gpuProfile) ? raw.gpuProfile : 'power_saving';
  const id = String(raw?.id || `profile-${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, '') || `profile-${idx + 1}`;
  const name = String(raw?.name || `Profile ${idx + 1}`).trim() || `Profile ${idx + 1}`;
  return {
    id,
    name,
    minMhz,
    maxMhz,
    turbo: Boolean(raw?.turbo),
    epp,
    raplW,
    gpuMaxMhz,
    gpuProfile,
  };
}

export function loadProfiles(settings) {
  try {
    const parsed = JSON.parse(settings.get_string('profiles'));
    if (Array.isArray(parsed) && parsed.length > 0) {
      const seen = new Set();
      return parsed.map((p, i) => {
        const np = normalizeProfile(p, i);
        let uid = np.id;
        let k = 2;
        while (seen.has(uid))
          uid = `${np.id}-${k++}`;
        seen.add(uid);
        np.id = uid;
        return np;
      });
    }
  } catch {
    // Fall back to built-in defaults if JSON is invalid
  }
  return DEFAULT_PROFILES.map((p, i) => normalizeProfile(p, i));
}

export function saveProfiles(settings, profiles) {
  const clean = profiles.map((p, i) => normalizeProfile(p, i));
  settings.set_string('profiles', JSON.stringify(clean));
  return clean;
}

export function formatProfileSummary(p) {
  const cap = `${p.maxMhz} MHz`;
  const turbo = p.turbo ? 'Turbo' : 'No Turbo';
  const power = p.raplW > 0 ? `${p.raplW}W` : 'AutoW';
  const gpu = p.gpuMaxMhz > 0 ? `GPU ${p.gpuMaxMhz}` : `GPU ${p.gpuProfile === 'power_saving' ? 'Save' : 'Base'}`;
  return `${cap} · ${turbo} · ${power} · ${gpu}`;
}
