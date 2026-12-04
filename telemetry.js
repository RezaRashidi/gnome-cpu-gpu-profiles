import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DECODER = new TextDecoder('utf-8');
export const RAPL_DIR = '/sys/class/powercap/intel-rapl:0';
const CPU_TEMP_DRIVERS = new Set(['coretemp', 'k10temp', 'zenpower', 'cpu_thermal']);

export function readSysText(path) {
  try {
    const [ok, bytes] = GLib.file_get_contents(path);
    if (!ok || !bytes) return '';
    return DECODER.decode(bytes).trim();
  } catch {
    return '';
  }
}

function listChildNames(dirPath) {
  const names = [];
  try {
    const dir = Gio.File.new_for_path(dirPath);
    const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
    let info;
    while ((info = en.next_file(null)) !== null)
      names.push(info.get_name());
    en.close(null);
    names.sort();
  } catch {
    // Ignore missing/unreadable sysfs paths
  }
  return names;
}

export function findGpuFreqDir() {
  for (const card of listChildNames('/sys/class/drm')) {
    if (!/^card\d+$/.test(card)) continue;
    const tileBase = `/sys/class/drm/${card}/device`;
    for (const tile of listChildNames(tileBase)) {
      if (!tile.startsWith('tile')) continue;
      const gtBase = `${tileBase}/${tile}`;
      for (const gt of listChildNames(gtBase)) {
        if (!gt.startsWith('gt')) continue;
        for (const freq of listChildNames(`${gtBase}/${gt}`)) {
          if (!freq.startsWith('freq')) continue;
          const candidate = `${gtBase}/${gt}/${freq}`;
          if (GLib.file_test(`${candidate}/max_freq`, GLib.FileTest.EXISTS))
            return candidate;
        }
      }
    }
  }
  return null;
}

export function findHwmonPaths() {
  const paths = {
    coretemp: null,
    acpitz: null,
    iwlwifi: null,
    nvme: null,
    fans: [],
    fanPwm: null,
  };

  let fallbackFanBase = null;
  for (const nameEntry of listChildNames('/sys/class/hwmon')) {
    const base = `/sys/class/hwmon/${nameEntry}`;
    const name = readSysText(`${base}/name`);
    if (!paths.coretemp && CPU_TEMP_DRIVERS.has(name))
      paths.coretemp = `${base}/temp1_input`;
    else if (!paths.acpitz && name === 'acpitz')
      paths.acpitz = `${base}/temp1_input`;
    else if (!paths.iwlwifi && name.startsWith('iwlwifi'))
      paths.iwlwifi = `${base}/temp1_input`;
    else if (!paths.nvme && name === 'nvme')
      paths.nvme = `${base}/temp1_input`;

    if (GLib.file_test(`${base}/fan1_input`, GLib.FileTest.EXISTS)) {
      if (name === 'hp_g1i_fan') {
        fallbackFanBase = base;
        break;
      }
      if (!fallbackFanBase)
        fallbackFanBase = base;
    }
  }

  // Re-scan if break skipped temp sensors after hp_g1i_fan
  if (!paths.coretemp || !paths.acpitz || !paths.iwlwifi || !paths.nvme) {
    for (const nameEntry of listChildNames('/sys/class/hwmon')) {
      const base = `/sys/class/hwmon/${nameEntry}`;
      const name = readSysText(`${base}/name`);
      if (!paths.coretemp && CPU_TEMP_DRIVERS.has(name))
        paths.coretemp = `${base}/temp1_input`;
      else if (!paths.acpitz && name === 'acpitz')
        paths.acpitz = `${base}/temp1_input`;
      else if (!paths.iwlwifi && name.startsWith('iwlwifi'))
        paths.iwlwifi = `${base}/temp1_input`;
      else if (!paths.nvme && name === 'nvme')
        paths.nvme = `${base}/temp1_input`;
    }
  }

  if (fallbackFanBase) {
    for (let i = 1; i <= 4; i++) {
      const fp = `${fallbackFanBase}/fan${i}_input`;
      if (GLib.file_test(fp, GLib.FileTest.EXISTS))
        paths.fans.push(fp);
    }
    const pwmPath = `${fallbackFanBase}/pwm1`;
    if (GLib.file_test(pwmPath, GLib.FileTest.EXISTS))
      paths.fanPwm = pwmPath;
  }

  return paths;
}

export function getCpuPolicies() {
  return listChildNames('/sys/devices/system/cpu/cpufreq')
    .filter(name => name.startsWith('policy'))
    .map(name => `/sys/devices/system/cpu/cpufreq/${name}`);
}

export function getHardwareCaps(policies, gpuDir = findGpuFreqDir()) {
  let cpuMinMhz = 400;
  let cpuMaxMhz = 6000;
  if (policies.length > 0) {
    const cmin = Number.parseInt(readSysText(`${policies[0]}/cpuinfo_min_freq`), 10);
    let cmax = 0;
    for (const p of policies) {
      const v = Number.parseInt(readSysText(`${p}/cpuinfo_max_freq`), 10);
      if (!Number.isNaN(v) && v > cmax) cmax = v;
    }
    if (!Number.isNaN(cmin) && cmin > 0) cpuMinMhz = Math.round(cmin / 1000);
    if (cmax > 0) cpuMaxMhz = Math.round(cmax / 1000);
  }

  let gpuMinMhz = 100;
  let gpuMaxMhz = 3000;
  let hasGpuFreq = false;
  if (gpuDir) {
    const rpn = Number.parseInt(readSysText(`${gpuDir}/rpn_freq`), 10);
    const rp0 = Number.parseInt(readSysText(`${gpuDir}/rp0_freq`), 10);
    if (!Number.isNaN(rpn) && rpn > 0) gpuMinMhz = rpn;
    if (!Number.isNaN(rp0) && rp0 > 0) gpuMaxMhz = rp0;
    hasGpuFreq = true;
  }

  const hasTurboControl =
    GLib.file_test('/sys/devices/system/cpu/intel_pstate/no_turbo', GLib.FileTest.EXISTS) ||
    GLib.file_test('/sys/devices/system/cpu/cpufreq/boost', GLib.FileTest.EXISTS);

  return {cpuMinMhz, cpuMaxMhz, gpuMinMhz, gpuMaxMhz, hasGpuFreq, hasTurboControl};
}

function readTempC(path) {
  if (!path) return null;
  const mC = Number.parseInt(readSysText(path), 10);
  return Number.isNaN(mC) ? null : Math.round(mC / 1000);
}

function readInt(path) {
  if (!path) return null;
  const v = Number.parseInt(readSysText(path), 10);
  return Number.isNaN(v) ? null : v;
}

function formatCompactRpm(rpm) {
  if (rpm >= 1000)
    return `${(rpm / 1000).toFixed(1)}k`;
  return `${rpm}`;
}

export function readCpuStatSample() {
  const text = readSysText('/proc/stat');
  const firstLine = text.split('\n')[0] || '';
  const parts = firstLine.trim().split(/\s+/);
  if (parts[0] !== 'cpu' || parts.length < 5)
    return null;
  const nums = parts.slice(1, 9).map(v => Number.parseInt(v, 10) || 0);
  const idle = (nums[3] || 0) + (nums[4] || 0);
  const total = nums.reduce((acc, n) => acc + n, 0);
  return total > 0 ? {total, idle} : null;
}

function readCpuUsagePct(state) {
  const cur = readCpuStatSample();
  if (!cur) return null;

  const prev = state?._cpuPrev;
  if (state) state._cpuPrev = cur;

  if (prev && cur.total > prev.total) {
    const dt = cur.total - prev.total;
    const di = Math.max(0, cur.idle - prev.idle);
    return Math.max(0, Math.min(100, Math.round(((dt - di) * 100) / dt)));
  }

  const busy = Math.max(0, cur.total - cur.idle);
  return Math.max(0, Math.min(100, Math.round((busy * 100) / cur.total)));
}

function readMemoryInfo() {
  const text = readSysText('/proc/meminfo');
  if (!text)
    return {ramUsedGb: null, ramTotalGb: null, ramAvailGb: null, ramPct: null, swapUsedGb: null, swapTotalGb: null};

  const vals = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^([A-Za-z0-9_()]+):\s+(\d+)\s+kB/);
    if (m) vals[m[1]] = Number.parseInt(m[2], 10);
  }

  const totalKb = vals.MemTotal || 0;
  const availKb = vals.MemAvailable !== undefined
    ? vals.MemAvailable
    : ((vals.MemFree || 0) + (vals.Buffers || 0) + (vals.Cached || 0));
  const usedKb = Math.max(0, totalKb - availKb);

  const swapTotalKb = vals.SwapTotal || 0;
  const swapFreeKb = vals.SwapFree || 0;
  const swapUsedKb = Math.max(0, swapTotalKb - swapFreeKb);
  const kBtoGiB = kb => (kb / (1024 * 1024)).toFixed(1);

  return {
    ramUsedGb: totalKb > 0 ? kBtoGiB(usedKb) : null,
    ramTotalGb: totalKb > 0 ? kBtoGiB(totalKb) : null,
    ramAvailGb: totalKb > 0 ? kBtoGiB(availKb) : null,
    ramPct: totalKb > 0 ? Math.max(0, Math.min(100, Math.round((usedKb * 100) / totalKb))) : null,
    swapUsedGb: swapTotalKb > 0 ? kBtoGiB(swapUsedKb) : null,
    swapTotalGb: swapTotalKb > 0 ? kBtoGiB(swapTotalKb) : null,
  };
}

export function readLiveTelemetry(policies, hwmon, gpuDir = findGpuFreqDir()) {
  if (hwmon && (!hwmon.fans || hwmon.fans.length === 0 || !GLib.file_test(hwmon.fans[0], GLib.FileTest.EXISTS))) {
    const fresh = findHwmonPaths();
    hwmon.fans = fresh.fans;
    hwmon.fanPwm = fresh.fanPwm;
  }

  let sumKhz = 0;
  let count = 0;
  for (const p of policies) {
    const v = readInt(`${p}/scaling_cur_freq`);
    if (v !== null) {
      sumKhz += v;
      count++;
    }
  }
  const avgGhz = count > 0 ? `${(sumKhz / count / 1000000).toFixed(2)}G` : '--';

  const capKhz = policies.length ? readInt(`${policies[0]}/scaling_max_freq`) : null;
  const cpuCapMhz = capKhz !== null ? Math.round(capKhz / 1000) : null;
  const epp = policies.length ? (readSysText(`${policies[0]}/energy_performance_preference`) || '?') : '?';

  let turboLabel = '?';
  const noTurbo = readSysText('/sys/devices/system/cpu/intel_pstate/no_turbo');
  if (noTurbo === '0') turboLabel = 'On';
  else if (noTurbo === '1') turboLabel = 'Off';
  else {
    const boost = readSysText('/sys/devices/system/cpu/cpufreq/boost');
    if (boost === '1') turboLabel = 'On';
    else if (boost === '0') turboLabel = 'Off';
  }

  const pl1Uw = readInt(`${RAPL_DIR}/constraint_0_power_limit_uw`);
  const pl1Label = pl1Uw !== null ? `${Math.round(pl1Uw / 1000000)}W` : '?';

  const gpuCur = gpuDir ? (readSysText(`${gpuDir}/cur_freq`) || '?') : null;
  const gpuCap = gpuDir ? (readSysText(`${gpuDir}/max_freq`) || '?') : null;
  const gpuProfRaw = gpuDir ? readSysText(`${gpuDir}/power_profile`) : '';
  const profMatch = gpuProfRaw.match(/\[([^\]]+)\]/);
  const gpuProf = profMatch ? profMatch[1] : (gpuProfRaw || 'n/a');

  const cpuC = readTempC(hwmon?.coretemp);
  const boardC = readTempC(hwmon?.acpitz);
  const wifiC = readTempC(hwmon?.iwlwifi);
  const nvmeC = readTempC(hwmon?.nvme);
  const cpuUsagePct = readCpuUsagePct(hwmon);
  const mem = readMemoryInfo();

  const fanRpms = [];
  for (const fp of hwmon?.fans || []) {
    const rpm = readInt(fp);
    if (rpm !== null) fanRpms.push(rpm);
  }
  const pwmRaw = readInt(hwmon?.fanPwm);
  const fanDutyPct = pwmRaw !== null ? Math.round((Math.min(255, Math.max(0, pwmRaw)) * 100) / 255) : null;

  let maxFanRpm = null;
  let fansLine = null;
  let fanPanelLabel = null;
  let fanShortLabel = null;

  if (fanRpms.length > 0) {
    maxFanRpm = Math.max(...fanRpms);
    if (maxFanRpm === 0) {
      fansLine = `Fans: Idle (0 RPM · ${fanRpms.length} fan${fanRpms.length > 1 ? 's' : ''})`;
      fanPanelLabel = '0 RPM';
      fanShortLabel = '0rpm';
    } else {
      const rpmText = fanRpms.map((rpm, idx) => `F${idx + 1} ${rpm}`).join(' · ');
      const dutyText = fanDutyPct !== null && fanDutyPct > 0 ? ` (${fanDutyPct}%)` : '';
      fansLine = `Fans: ${rpmText} RPM${dutyText}`;
      fanPanelLabel = `${maxFanRpm} RPM`;
      fanShortLabel = `${formatCompactRpm(maxFanRpm)}rpm`;
    }
  }

  const tempParts = [
    cpuC !== null ? `CPU ${cpuC}°C` : null,
    boardC !== null ? `Board ${boardC}°C` : null,
    wifiC !== null ? `Wi-Fi ${wifiC}°C` : null,
    nvmeC !== null ? `NVMe ${nvmeC}°C` : null,
  ].filter(Boolean);

  return {
    avgGhz,
    cpuCapLabel: cpuCapMhz !== null ? `${cpuCapMhz}MHz` : '?',
    cpuUsagePct,
    epp,
    turboLabel,
    pl1Label,
    gpuCur,
    gpuCap,
    gpuProf,
    cpuC,
    ...mem,
    fanRpms,
    fanDutyPct,
    maxFanRpm,
    fansLine,
    fanPanelLabel,
    fanShortLabel,
    tempsLine: tempParts.length > 0 ? tempParts.join(' · ') : 'Temp --',
  };
}
