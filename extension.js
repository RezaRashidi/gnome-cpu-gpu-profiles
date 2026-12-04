import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as QuickSettings from 'resource:///org/gnome/shell/ui/quickSettings.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
  formatProfileSummary,
  loadProfiles,
  sanitizeFontFamily,
  sanitizeFontSize,
  sanitizeFontWeight,
  sanitizeHexColor,
  sanitizePanelMinWidth,
  sanitizeRamFormat,
} from './profiles.js';
import {
  findGpuFreqDir,
  findHwmonPaths,
  getCpuPolicies,
  readLiveTelemetry,
  readSysText,
} from './telemetry.js';

const CTL_BIN = '/usr/local/bin/cpu-freq-ctl';
const POLKIT_FILE = '/usr/share/polkit-1/actions/com.local.cpufreq.policy';

function runSubprocessAsync(argv, callback) {
  try {
    const proc = Gio.Subprocess.new(
      argv,
      Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
    );
    proc.communicate_utf8_async(null, null, (p, res) => {
      try {
        const [, stdout, stderr] = p.communicate_utf8_finish(res);
        callback(p.get_successful(), stdout || '', stderr || '');
      } catch (e) {
        callback(false, '', String(e));
      }
    });
  } catch (e) {
    callback(false, '', String(e));
  }
}

const CpuFreqToggle = GObject.registerClass(
class CpuFreqToggle extends QuickSettings.QuickMenuToggle {
  _init(extension) {
    super._init({
      title: 'CPU / GPU Freq',
      subtitle: 'System Default',
      iconName: 'speedometer-symbolic',
      toggleMode: true,
    });
    this._ext = extension;
    this._settings = extension.getSettings();
    this._destroyed = false;
    this._syncingUi = false;
    this._busy = false;
    this._lastTempC = null;
    this._lastFanShort = null;
    this._profileItems = new Map();

    this.menu.setHeader('speedometer-symbolic', 'CPU & GPU Frequency Profiles');

    this._statsItem = new PopupMenu.PopupMenuItem('Reading sensors…', {reactive: false});
    this._statsItem.label.add_style_class_name('cpu-freq-stats-item');
    this.menu.addMenuItem(this._statsItem);
    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    this._profilesSection = new PopupMenu.PopupMenuSection();
    this.menu.addMenuItem(this._profilesSection);

    this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

    this._installHelperItem = this.menu.addAction('Install System Helper (1-Time)…', () => {
      this._ext.installHelper();
    });

    const settingsItem = this.menu.addAction('Manage Profiles…', () => {
      this.menu.close();
      Main.panel.closeQuickSettings();
      Promise.resolve(this._ext.openPreferences()).catch(() => {});
    });
    settingsItem.visible = true;

    this.connect('clicked', () => {
      if (this._syncingUi || this._busy) return;
      const next = !this._settings.get_boolean('enabled');
      this._settings.set_boolean('enabled', next);
    });

    this.menu.connect('open-state-changed', (_menu, isOpen) => {
      if (isOpen && !this._destroyed) {
        this._rebuildProfilesMenu();
        this._ext.updateLiveTelemetry();
      }
    });

    this._settingsChangedIds = [
      this._settings.connect('changed::enabled', () => this._refreshHeader()),
      this._settings.connect('changed::active-profile-id', () => this._rebuildProfilesMenu()),
      this._settings.connect('changed::profiles', () => this._rebuildProfilesMenu()),
    ];

    this._disableItem = null;
    this._rebuildProfilesMenu();
    this._refreshHeader();
  }

  _isHelperInstalled() {
    return (
      GLib.file_test(CTL_BIN, GLib.FileTest.IS_EXECUTABLE) &&
      GLib.file_test(POLKIT_FILE, GLib.FileTest.EXISTS)
    );
  }

  _rebuildProfilesMenu() {
    if (this._destroyed) return;
    this._profilesSection.removeAll();
    this._profileItems.clear();
    this._disableItem = null;

    const profiles = loadProfiles(this._settings);
    const activeId = this._settings.get_string('active-profile-id');
    const isEnabled = this._settings.get_boolean('enabled');

    for (const prof of profiles) {
      const item = new PopupMenu.PopupMenuItem(`${prof.name}  (${formatProfileSummary(prof)})`);
      item.setOrnament(
        isEnabled && prof.id === activeId
          ? PopupMenu.Ornament.DOT
          : PopupMenu.Ornament.NONE,
      );
      item.connect('activate', () => {
        this._settings.set_string('active-profile-id', prof.id);
        this._settings.set_boolean('enabled', true);
      });
      this._profilesSection.addMenuItem(item);
      this._profileItems.set(prof.id, item);
    }

    this._profilesSection.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
    this._disableItem = new PopupMenu.PopupMenuItem('Disable Override (System Default)');
    this._disableItem.setOrnament(
      !isEnabled ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE,
    );
    this._disableItem.connect('activate', () => {
      this._settings.set_boolean('enabled', false);
    });
    this._profilesSection.addMenuItem(this._disableItem);

    this._installHelperItem.visible = !this._isHelperInstalled();
    this._refreshHeader();
  }

  _refreshHeader() {
    if (this._destroyed) return;
    const isEnabled = this._settings.get_boolean('enabled');
    const profiles = loadProfiles(this._settings);
    const activeId = this._settings.get_string('active-profile-id');
    const active = profiles.find(p => p.id === activeId) || profiles[0];

    this._syncingUi = true;
    this.checked = isEnabled;
    const tempSuffix = this._lastTempC !== null ? ` · ${this._lastTempC}°C` : '';
    const fanSuffix = this._lastFanShort ? ` · ${this._lastFanShort}` : '';
    if (this._busy) {
      this.subtitle = 'Applying…';
    } else if (!this._isHelperInstalled()) {
      this.subtitle = 'Helper not installed';
    } else if (isEnabled && active) {
      this.subtitle = `${active.name} · ${(active.maxMhz / 1000).toFixed(1)}G${tempSuffix}${fanSuffix}`;
    } else {
      this.subtitle = `System Default${tempSuffix}${fanSuffix}`;
    }
    this._syncingUi = false;

    for (const [id, item] of this._profileItems.entries()) {
      item.setOrnament(
        isEnabled && active && id === active.id
          ? PopupMenu.Ornament.DOT
          : PopupMenu.Ornament.NONE,
      );
    }
    if (this._disableItem) {
      this._disableItem.setOrnament(
        !isEnabled ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE,
      );
    }
  }

  setBusy(busy) {
    this._busy = busy;
    this._refreshHeader();
  }

  updateStatsText(text, tempC = null, fanShort = null) {
    if (!this._destroyed) {
      this._statsItem.label.text = text;
      if (tempC !== this._lastTempC || fanShort !== this._lastFanShort) {
        this._lastTempC = tempC;
        this._lastFanShort = fanShort;
        this._refreshHeader();
      }
    }
  }

  destroy() {
    this._destroyed = true;
    for (const id of this._settingsChangedIds)
      this._settings.disconnect(id);
    this._settingsChangedIds = [];
    super.destroy();
  }
});

const CpuFreqIndicator = GObject.registerClass(
class CpuFreqIndicator extends QuickSettings.SystemIndicator {
  _init(extension) {
    super._init();
    this._ext = extension;
    this._settings = extension.getSettings();

    this._indicator = this._addIndicator();
    this._indicator.icon_name = 'speedometer-symbolic';

    this._label = new St.Label({
      text: '',
      y_align: Clutter.ActorAlign.CENTER,
      style_class: 'cpu-freq-panel-label',
    });
    this._label.visible = false;
    this.add_child(this._label);

    this._toggle = new CpuFreqToggle(extension);
    this.quickSettingsItems.push(this._toggle);

    this._panelWatchIds = [
      this._settings.connect('changed::show-panel-label', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::show-panel-cpu-usage', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::show-panel-ram', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::panel-ram-format', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::show-panel-fan', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::panel-text-color', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::panel-font-family', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::panel-font-size', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::panel-font-weight', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::panel-fixed-width', () => this._ext.updateLiveTelemetry()),
      this._settings.connect('changed::panel-min-width', () => this._ext.updateLiveTelemetry()),
    ];
  }

  _formatRamPanel(t, ramFmt) {
    if (t.ramPct === null) return null;
    if (ramFmt === 'gb') return `RAM ${t.ramUsedGb}G`;
    if (ramFmt === 'both') return `RAM ${t.ramUsedGb}G (${t.ramPct}%)`;
    return `RAM ${t.ramPct}%`;
  }

  updatePanelDisplay(t, overrideActive) {
    const showLabel = this._settings.get_boolean('show-panel-label');
    const showCpuUsage = this._settings.get_boolean('show-panel-cpu-usage');
    const showRam = this._settings.get_boolean('show-panel-ram');
    const ramFmt = sanitizeRamFormat(this._settings.get_string('panel-ram-format'));
    const showFan = this._settings.get_boolean('show-panel-fan');
    const color = sanitizeHexColor(this._settings.get_string('panel-text-color'), '#ffffff');
    const fontFamily = sanitizeFontFamily(this._settings.get_string('panel-font-family'));
    const fontSize = sanitizeFontSize(this._settings.get_int('panel-font-size'));
    const fontWeight = sanitizeFontWeight(this._settings.get_string('panel-font-weight'));
    const fixedWidth = this._settings.get_boolean('panel-fixed-width');
    const minWidthPx = sanitizePanelMinWidth(this._settings.get_int('panel-min-width'));

    this._indicator.visible = overrideActive;
    this._label.visible = showLabel;

    if (!showLabel) {
      this._label.text = '';
      return;
    }

    const parts = [
      showCpuUsage && t.cpuUsagePct !== null ? `${t.avgGhz} ${t.cpuUsagePct}%` : t.avgGhz,
    ];
    if (showRam) {
      const ramPart = this._formatRamPanel(t, ramFmt);
      if (ramPart) parts.push(ramPart);
    }
    if (t.cpuC !== null) parts.push(`${t.cpuC}°C`);
    if (showFan && t.maxFanRpm !== null) parts.push(`${t.maxFanRpm}rpm`);

    this._label.text = parts.join(' · ');

    const styleParts = [
      `color: ${color}`,
      `font-size: ${fontSize}px`,
      `font-weight: ${fontWeight}`,
    ];
    if (fontFamily)
      styleParts.push(`font-family: "${fontFamily}"`);
    if (fixedWidth)
      styleParts.push(`min-width: ${minWidthPx}px`, 'text-align: right');

    this._label.set_style(`${styleParts.join('; ')};`);

    if (overrideActive)
      this._label.add_style_class_name('cpu-freq-panel-label-active');
    else
      this._label.remove_style_class_name('cpu-freq-panel-label-active');
  }

  destroy() {
    for (const id of this._panelWatchIds || [])
      this._settings.disconnect(id);
    this._panelWatchIds = [];
    this.quickSettingsItems.forEach(item => {
      if (item.menu) item.menu.destroy();
      item.destroy();
    });
    super.destroy();
  }
});

export default class CpuFreqExtension extends Extension {
  enable() {
    this._settings = this.getSettings();
    this._policies = getCpuPolicies();
    this._gpuDir = findGpuFreqDir();
    this._hwmon = findHwmonPaths();
    this._reapplyTimerId = 0;
    this._syncDebounceId = 0;
    this._pollTimerId = 0;
    this._qsMenuOpenId = 0;
    this._upowerProxy = null;
    this._upowerSigId = 0;
    this._sleepSubId = 0;
    this._applying = false;

    this._indicator = new CpuFreqIndicator(this);
    Main.panel.statusArea.quickSettings.addExternalIndicator(this._indicator);

    this._qsMenuOpenId = Main.panel.statusArea.quickSettings.menu.connect(
      'open-state-changed',
      (_menu, isOpen) => {
        if (isOpen) this.updateLiveTelemetry();
      },
    );

    this._settingsWatchIds = [
      this._settings.connect('changed::enabled', () => this._scheduleHardwareSync(true)),
      this._settings.connect('changed::active-profile-id', () => {
        if (this._settings.get_boolean('enabled'))
          this._scheduleHardwareSync(true);
      }),
      this._settings.connect('changed::profiles', () => {
        if (this._settings.get_boolean('enabled'))
          this._scheduleHardwareSync(true);
      }),
    ];

    this._setupPowerMonitors();
    this.updateLiveTelemetry();

    this._pollTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 3, () => {
      if (
        Main.panel.statusArea.quickSettings.menu.isOpen ||
        this._indicator?._toggle?.menu?.isOpen ||
        this._settings.get_boolean('show-panel-label')
      ) {
        this.updateLiveTelemetry();
      }
      return GLib.SOURCE_CONTINUE;
    });

    if (this._settings.get_boolean('enabled'))
      this.syncHardwareState(false);
  }

  installHelper() {
    const script = `${this.path}/helper/install-helper.sh`;
    this._indicator?._toggle.setBusy(true);
    runSubprocessAsync(['pkexec', 'bash', script], (ok, _out, err) => {
      this._indicator?._toggle.setBusy(false);
      if (!this._indicator) return;
      this._indicator._toggle._rebuildProfilesMenu();
      if (ok) {
        Main.notify('CPU / GPU Freq', 'Helper installed successfully.');
        if (this._settings.get_boolean('enabled'))
          this.syncHardwareState(true);
      } else if (err && !err.includes('dismissed')) {
        Main.notify('CPU / GPU Freq', err.trim());
      }
    });
  }

  _scheduleHardwareSync(force = true) {
    if (this._syncDebounceId)
      GLib.source_remove(this._syncDebounceId);
    this._syncDebounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
      this._syncDebounceId = 0;
      if (this._settings)
        this.syncHardwareState(force);
      return GLib.SOURCE_REMOVE;
    });
  }

  _setupPowerMonitors() {
    try {
      this._upowerProxy = Gio.DBusProxy.new_for_bus_sync(
        Gio.BusType.SYSTEM,
        Gio.DBusProxyFlags.NONE,
        null,
        'org.freedesktop.UPower',
        '/org/freedesktop/UPower',
        'org.freedesktop.UPower',
        null,
      );
      this._upowerSigId = this._upowerProxy.connect('g-properties-changed', (_proxy, changed) => {
        if (changed.lookup_value('OnBattery', null) !== null)
          this._schedulePowerReapply();
      });
    } catch (e) {
      logError(e, '[cpu-freq] UPower monitor failed');
    }

    try {
      this._sleepSubId = Gio.DBus.system.signal_subscribe(
        'org.freedesktop.login1',
        'org.freedesktop.login1.Manager',
        'PrepareForSleep',
        '/org/freedesktop/login1',
        null,
        Gio.DBusSignalFlags.NONE,
        (_conn, _sender, _path, _iface, _signal, params) => {
          const [goingToSleep] = params.deep_unpack();
          if (!goingToSleep)
            this._schedulePowerReapply();
        },
      );
    } catch (e) {
      logError(e, '[cpu-freq] login1 sleep monitor failed');
    }
  }

  _schedulePowerReapply() {
    if (!this._settings.get_boolean('enabled') || !this._settings.get_boolean('reapply-on-power'))
      return;
    if (this._reapplyTimerId)
      GLib.source_remove(this._reapplyTimerId);
    this._reapplyTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
      this._reapplyTimerId = 0;
      if (this._settings.get_boolean('enabled'))
        this.syncHardwareState(true);
      return GLib.SOURCE_REMOVE;
    });
  }

  _hardwareMatchesProfile(prof) {
    if (!this._policies.length) return false;
    const p0 = this._policies[0];
    const curMaxKhz = Number.parseInt(readSysText(`${p0}/scaling_max_freq`), 10);
    const epp = readSysText(`${p0}/energy_performance_preference`);
    const noTurbo = readSysText('/sys/devices/system/cpu/intel_pstate/no_turbo');
    if (noTurbo) {
      if (noTurbo !== (prof.turbo ? '0' : '1')) return false;
    } else {
      const boost = readSysText('/sys/devices/system/cpu/cpufreq/boost');
      if (boost && boost !== (prof.turbo ? '1' : '0')) return false;
    }
    if (epp && epp !== prof.epp) return false;
    const cmax = Number.parseInt(readSysText(`${p0}/cpuinfo_max_freq`), 10);
    const expectedMax = Number.isNaN(cmax) ? prof.maxMhz * 1000 : Math.min(prof.maxMhz * 1000, cmax);
    if (!Number.isNaN(curMaxKhz) && Math.abs(curMaxKhz - expectedMax) > 50000) return false;

    if (prof.gpuMaxMhz > 0 && this._gpuDir && GLib.file_test(`${this._gpuDir}/max_freq`, GLib.FileTest.EXISTS)) {
      const gpuMax = Number.parseInt(readSysText(`${this._gpuDir}/max_freq`), 10);
      if (!Number.isNaN(gpuMax) && Math.abs(gpuMax - prof.gpuMaxMhz) > 50) return false;
    }
    return true;
  }

  syncHardwareState(force = true) {
    if (this._applying) return;
    if (!GLib.file_test(CTL_BIN, GLib.FileTest.IS_EXECUTABLE)) {
      this._indicator?._toggle._refreshHeader();
      return;
    }

    const enabled = this._settings.get_boolean('enabled');
    const profiles = loadProfiles(this._settings);
    const activeId = this._settings.get_string('active-profile-id');
    const active = profiles.find(p => p.id === activeId) || profiles[0];

    let args;
    if (enabled && active) {
      if (!force && this._hardwareMatchesProfile(active))
        return;
      args = [
        'apply',
        String(active.minMhz * 1000),
        String(active.maxMhz * 1000),
        active.turbo ? '1' : '0',
        active.epp,
        String(active.raplW),
        String(active.gpuMaxMhz),
        active.gpuProfile,
      ];
    } else {
      args = ['restore'];
    }

    this._applying = true;
    this._indicator?._toggle.setBusy(true);
    runSubprocessAsync(['pkexec', CTL_BIN, ...args], (ok, _out, err) => {
      this._applying = false;
      if (!this._indicator) return;
      this._indicator._toggle.setBusy(false);
      if (!ok && err && !err.includes('dismissed')) {
        Main.notify('CPU / GPU Freq', err.trim());
      }
      this.updateLiveTelemetry();
    });
  }

  updateLiveTelemetry() {
    if (!this._indicator) return;
    const t = readLiveTelemetry(this._policies, this._hwmon, this._gpuDir);
    const overrideActive = this._settings.get_boolean('enabled');
    this._indicator.updatePanelDisplay(t, overrideActive);
    const cpuUsagePart = t.cpuUsagePct !== null ? ` · ${t.cpuUsagePct}%` : '';
    const gpuPart = t.gpuCap ? ` · GPU ${t.gpuCap}MHz` : '';
    const ramPart = t.ramPct !== null ? `\nRAM ${t.ramUsedGb}/${t.ramTotalGb}G (${t.ramPct}%) · PL1 ${t.pl1Label}` : '';
    const fanSuffix = t.fansLine ? `\n${t.fansLine}` : '';
    this._indicator._toggle.updateStatsText(
      `CPU ${t.avgGhz}${cpuUsagePart} (cap ${t.cpuCapLabel})${gpuPart} · Turbo ${t.turboLabel}${ramPart}\n${t.tempsLine}${fanSuffix}`,
      t.cpuC,
      t.fanShortLabel,
    );
  }

  disable() {
    if (this._pollTimerId) {
      GLib.source_remove(this._pollTimerId);
      this._pollTimerId = 0;
    }
    if (this._reapplyTimerId) {
      GLib.source_remove(this._reapplyTimerId);
      this._reapplyTimerId = 0;
    }
    if (this._syncDebounceId) {
      GLib.source_remove(this._syncDebounceId);
      this._syncDebounceId = 0;
    }
    if (this._qsMenuOpenId) {
      Main.panel.statusArea.quickSettings.menu.disconnect(this._qsMenuOpenId);
      this._qsMenuOpenId = 0;
    }
    if (this._upowerProxy && this._upowerSigId) {
      this._upowerProxy.disconnect(this._upowerSigId);
      this._upowerSigId = 0;
      this._upowerProxy = null;
    }
    if (this._sleepSubId) {
      Gio.DBus.system.signal_unsubscribe(this._sleepSubId);
      this._sleepSubId = 0;
    }
    for (const id of this._settingsWatchIds || [])
      this._settings.disconnect(id);
    this._settingsWatchIds = [];

    if (this._indicator) {
      this._indicator.destroy();
      this._indicator = null;
    }
    this._settings = null;
  }
}
