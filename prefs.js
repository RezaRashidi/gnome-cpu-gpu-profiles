import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import Pango from 'gi://Pango';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
  EPP_VALUES,
  FONT_WEIGHT_OPTIONS,
  GPU_PROFILE_VALUES,
  RAM_FORMAT_OPTIONS,
  formatProfileSummary,
  loadProfiles,
  normalizeProfile,
  sanitizeFontFamily,
  sanitizeFontSize,
  sanitizeFontWeight,
  sanitizeHexColor,
  sanitizePanelMinWidth,
  sanitizeRamFormat,
  saveProfiles,
} from './profiles.js';
import {
  findGpuFreqDir,
  findHwmonPaths,
  getCpuPolicies,
  getHardwareCaps,
  readLiveTelemetry,
} from './telemetry.js';

const CTL_BIN = '/usr/local/bin/cpu-freq-ctl';
const POLKIT_FILE = '/usr/share/polkit-1/actions/com.local.cpufreq.policy';

const PREFS_CSS = `
.cpufreq-dash-card {
  border-radius: 12px;
  padding: 12px 14px;
  background-color: alpha(currentColor, 0.045);
  border: 1px solid alpha(currentColor, 0.11);
}
.cpufreq-card-title {
  font-size: 0.85em;
  font-weight: 600;
  opacity: 0.72;
}
.cpufreq-hero {
  font-size: 1.45em;
  font-weight: 700;
  font-feature-settings: "tnum";
}
.cpufreq-sub {
  font-size: 0.84em;
  opacity: 0.76;
  font-feature-settings: "tnum";
}
.cpufreq-pill {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 0.76em;
  font-weight: 600;
}
.cpufreq-pill-idle {
  background-color: alpha(currentColor, 0.09);
  opacity: 0.8;
}
.cpufreq-pill-active {
  background-color: alpha(@accent_bg_color, 0.22);
  color: @accent_color;
}
.cpufreq-pill-warm {
  background-color: rgba(245, 194, 17, 0.22);
  color: #e5a50a;
}
.cpufreq-pill-hot {
  background-color: rgba(224, 27, 36, 0.22);
  color: #e01b24;
}
`;

let cssProviderInstalled = false;

function ensurePrefsCss() {
  if (cssProviderInstalled) return;
  const display = Gdk.Display.get_default();
  if (!display) return;
  const provider = new Gtk.CssProvider();
  provider.load_from_string(PREFS_CSS);
  Gtk.StyleContext.add_provider_for_display(
    display,
    provider,
    Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION,
  );
  cssProviderInstalled = true;
}

function esc(str) {
  return GLib.markup_escape_text(String(str ?? ''), -1);
}

function rgbaToHex(rgba) {
  const clampByte = v => Math.max(0, Math.min(255, Math.round(v * 255)));
  const r = clampByte(rgba.red).toString(16).padStart(2, '0');
  const g = clampByte(rgba.green).toString(16).padStart(2, '0');
  const b = clampByte(rgba.blue).toString(16).padStart(2, '0');
  return `#${r}${g}${b}`;
}

function parseHexToRgba(hex) {
  const rgba = new Gdk.RGBA();
  const safe = sanitizeHexColor(hex, '#ffffff');
  if (!rgba.parse(safe))
    rgba.parse('#ffffff');
  return rgba;
}

function createHelpButton(title, bodyText) {
  const box = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    margin_top: 8,
    margin_bottom: 8,
    margin_start: 10,
    margin_end: 10,
  });

  const heading = new Gtk.Label({
    label: title,
    xalign: 0,
    use_markup: false,
    css_classes: ['heading'],
  });
  const body = new Gtk.Label({
    label: bodyText,
    xalign: 0,
    use_markup: false,
    wrap: true,
    max_width_chars: 46,
  });

  box.append(heading);
  box.append(body);

  const popover = new Gtk.Popover({child: box});
  return new Gtk.MenuButton({
    icon_name: 'help-about-symbolic',
    valign: Gtk.Align.CENTER,
    tooltip_text: `Help: ${title}`,
    css_classes: ['flat', 'circular'],
    popover,
  });
}

function addHelpButton(row, title, bodyText) {
  row.add_suffix(createHelpButton(title, bodyText));
}

function createMetricCard(iconName, title, helpTitle, helpBody) {
  const card = new Gtk.Box({
    orientation: Gtk.Orientation.VERTICAL,
    spacing: 6,
    hexpand: true,
    css_classes: ['cpufreq-dash-card'],
  });

  const topRow = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 6,
  });
  const icon = new Gtk.Image({
    icon_name: iconName,
    pixel_size: 16,
    opacity: 0.8,
  });
  const titleLbl = new Gtk.Label({
    label: title,
    xalign: 0,
    hexpand: true,
    use_markup: false,
    css_classes: ['cpufreq-card-title'],
  });
  const helpBtn = createHelpButton(helpTitle, helpBody);

  topRow.append(icon);
  topRow.append(titleLbl);
  topRow.append(helpBtn);

  const midRow = new Gtk.Box({
    orientation: Gtk.Orientation.HORIZONTAL,
    spacing: 8,
  });
  const heroLbl = new Gtk.Label({
    label: '--',
    xalign: 0,
    hexpand: true,
    use_markup: false,
    css_classes: ['cpufreq-hero'],
  });
  const pillLbl = new Gtk.Label({
    label: '',
    valign: Gtk.Align.CENTER,
    use_markup: false,
    css_classes: ['cpufreq-pill', 'cpufreq-pill-idle'],
  });
  midRow.append(heroLbl);
  midRow.append(pillLbl);

  const subLbl = new Gtk.Label({
    label: 'Reading sensors…',
    xalign: 0,
    wrap: true,
    use_markup: false,
    css_classes: ['cpufreq-sub'],
  });

  card.append(topRow);
  card.append(midRow);
  card.append(subLbl);

  const setPill = (text, toneClass) => {
    pillLbl.label = text;
    pillLbl.visible = Boolean(text);
    for (const cls of ['cpufreq-pill-idle', 'cpufreq-pill-active', 'cpufreq-pill-warm', 'cpufreq-pill-hot'])
      pillLbl.remove_css_class(cls);
    pillLbl.add_css_class(toneClass || 'cpufreq-pill-idle');
  };

  return {card, heroLbl, subLbl, setPill};
}

export default class CpuFreqPreferences extends ExtensionPreferences {
  fillPreferencesWindow(window) {
    ensurePrefsCss();

    const settings = this.getSettings();
    window.set_default_size(700, 860);

    const policies = getCpuPolicies();
    const gpuDir = findGpuFreqDir();
    const hwmon = findHwmonPaths();
    const caps = getHardwareCaps(policies, gpuDir);

    const page = new Adw.PreferencesPage({
      title: esc('CPU & GPU Profiles'),
      icon_name: 'speedometer-symbolic',
    });
    window.add(page);

    // 0. Live Hardware Telemetry Dashboard
    const disableHeaderBtn = new Gtk.Button({
      label: 'Disable Override',
      valign: Gtk.Align.CENTER,
      css_classes: ['destructive-action'],
    });
    disableHeaderBtn.connect('clicked', () => {
      settings.set_boolean('enabled', false);
    });

    const liveGroup = new Adw.PreferencesGroup({
      title: 'Live Hardware Status',
      description: 'Updated every 2 seconds directly from kernel sensors.',
      header_suffix: disableHeaderBtn,
    });
    page.add(liveGroup);

    const dashContainer = new Gtk.Box({
      orientation: Gtk.Orientation.VERTICAL,
      spacing: 10,
      margin_top: 2,
      margin_bottom: 4,
    });

    const modeBanner = new Gtk.Box({
      orientation: Gtk.Orientation.HORIZONTAL,
      spacing: 8,
      css_classes: ['cpufreq-dash-card'],
    });
    const modeTitle = new Gtk.Label({
      label: 'System Default Mode',
      xalign: 0,
      hexpand: true,
      use_markup: false,
      css_classes: ['heading'],
    });
    const modePill = new Gtk.Label({
      label: 'Default',
      valign: Gtk.Align.CENTER,
      use_markup: false,
      css_classes: ['cpufreq-pill', 'cpufreq-pill-idle'],
    });
    modeBanner.append(modeTitle);
    modeBanner.append(modePill);
    dashContainer.append(modeBanner);

    const grid = new Gtk.Grid({
      row_spacing: 10,
      column_spacing: 10,
      row_homogeneous: true,
      column_homogeneous: true,
    });

    const cpuCard = createMetricCard(
      'computer-symbolic',
      'CPU Frequency',
      'Live CPU Telemetry',
      'Shows live average clock across all CPU cores, active max frequency cap, Turbo/Boost state, and current EPP policy.',
    );
    const cpuUsageCard = createMetricCard(
      'power-profile-balanced-symbolic',
      'CPU Usage',
      'Live CPU Load',
      'Shows live aggregate CPU utilization percentage across all logical threads from /proc/stat.',
    );
    const ramCard = createMetricCard(
      'drive-harddisk-solidstate-symbolic',
      'System RAM',
      'Live Memory Usage',
      'Shows used vs total system RAM (GiB and %) and Swap usage from /proc/meminfo.',
    );
    const gpuCard = createMetricCard(
      'video-display-symbolic',
      'GPU & Package Power',
      'Live GPU & Power Telemetry',
      'Shows current/max integrated GPU clock, active GPU power profile, and package RAPL PL1 wattage limit.',
    );
    const tempCard = createMetricCard(
      'power-profile-performance-symbolic',
      'Temperatures',
      'Live System Temperatures',
      'Shows live temperatures from kernel hwmon sensors (CPU package, ACPI board zone, Wi-Fi, NVMe).',
    );
    const fanCard = createMetricCard(
      'weather-windy-symbolic',
      'Cooling Fans',
      'Live Cooling Fan Speeds',
      'Shows live cooling fan RPM and duty cycle from kernel hwmon sensors (0 RPM means fans are stopped).',
    );

    grid.attach(cpuCard.card, 0, 0, 1, 1);
    grid.attach(cpuUsageCard.card, 1, 0, 1, 1);
    grid.attach(ramCard.card, 0, 1, 1, 1);
    grid.attach(gpuCard.card, 1, 1, 1, 1);
    grid.attach(tempCard.card, 0, 2, 1, 1);
    grid.attach(fanCard.card, 1, 2, 1, 1);
    dashContainer.append(grid);

    liveGroup.add(dashContainer);

    const refreshModeBanner = () => {
      const enabled = settings.get_boolean('enabled');
      const profiles = loadProfiles(settings);
      const activeId = settings.get_string('active-profile-id');
      const active = profiles.find(p => p.id === activeId) || profiles[0];
      disableHeaderBtn.sensitive = enabled;

      for (const cls of ['cpufreq-pill-idle', 'cpufreq-pill-active'])
        modePill.remove_css_class(cls);

      if (enabled && active) {
        modeTitle.label = `Custom Profile: ${active.name} (${formatProfileSummary(active)})`;
        modePill.label = 'Override Active';
        modePill.add_css_class('cpufreq-pill-active');
      } else {
        modeTitle.label = 'System Default Mode (TLP / Firmware Managed)';
        modePill.label = 'Disabled';
        modePill.add_css_class('cpufreq-pill-idle');
      }
    };

    const refreshLiveCards = () => {
      const t = readLiveTelemetry(policies, hwmon, gpuDir);

      const avgDisplay = t.avgGhz.endsWith('G') ? `${t.avgGhz.slice(0, -1)} GHz` : t.avgGhz;
      cpuCard.heroLbl.label = avgDisplay;
      cpuCard.setPill(
        `Turbo ${t.turboLabel}`,
        t.turboLabel === 'On' ? 'cpufreq-pill-active' : 'cpufreq-pill-idle',
      );
      cpuCard.subLbl.label = `Cap ${t.cpuCapLabel} · EPP ${t.epp}`;

      if (t.cpuUsagePct !== null) {
        cpuUsageCard.heroLbl.label = `${t.cpuUsagePct}%`;
        if (t.cpuUsagePct >= 75)
          cpuUsageCard.setPill('Heavy', 'cpufreq-pill-hot');
        else if (t.cpuUsagePct >= 35)
          cpuUsageCard.setPill('Moderate', 'cpufreq-pill-warm');
        else
          cpuUsageCard.setPill('Low', 'cpufreq-pill-active');
        cpuUsageCard.subLbl.label = `${policies.length} CPU policies active`;
      } else {
        cpuUsageCard.heroLbl.label = '--';
        cpuUsageCard.setPill('', 'cpufreq-pill-idle');
        cpuUsageCard.subLbl.label = 'Reading /proc/stat…';
      }

      if (t.ramPct !== null) {
        ramCard.heroLbl.label = `${t.ramPct}%`;
        ramCard.setPill(
          `${t.ramUsedGb} GiB`,
          t.ramPct >= 85 ? 'cpufreq-pill-hot' : t.ramPct >= 65 ? 'cpufreq-pill-warm' : 'cpufreq-pill-active',
        );
        const swapPart = t.swapTotalGb && Number(t.swapTotalGb) > 0
          ? ` · Swap ${t.swapUsedGb}/${t.swapTotalGb} GiB`
          : '';
        ramCard.subLbl.label = `Used ${t.ramUsedGb} / ${t.ramTotalGb} GiB · Free ${t.ramAvailGb} GiB${swapPart}`;
      } else {
        ramCard.heroLbl.label = '--';
        ramCard.setPill('', 'cpufreq-pill-idle');
        ramCard.subLbl.label = 'Reading /proc/meminfo…';
      }

      if (t.gpuCap) {
        gpuCard.heroLbl.label = `${t.gpuCur} MHz`;
        gpuCard.setPill(`PL1 ${t.pl1Label}`, 'cpufreq-pill-active');
        gpuCard.subLbl.label = `Max ${t.gpuCap} MHz · ${t.gpuProf}`;
      } else {
        gpuCard.heroLbl.label = `PL1 ${t.pl1Label}`;
        gpuCard.setPill('RAPL', 'cpufreq-pill-idle');
        gpuCard.subLbl.label = 'Integrated GPU sysfs not exposed';
      }

      if (t.cpuC !== null) {
        tempCard.heroLbl.label = `${t.cpuC}°C`;
        if (t.cpuC >= 75)
          tempCard.setPill('Hot', 'cpufreq-pill-hot');
        else if (t.cpuC >= 55)
          tempCard.setPill('Warm', 'cpufreq-pill-warm');
        else
          tempCard.setPill('Cool', 'cpufreq-pill-active');
      } else {
        tempCard.heroLbl.label = '--';
        tempCard.setPill('', 'cpufreq-pill-idle');
      }
      tempCard.subLbl.label = t.tempsLine.replace(/^CPU \d+°C · /, '');

      if (t.fanRpms.length > 0) {
        fanCard.heroLbl.label = `${t.maxFanRpm} RPM`;
        if (t.maxFanRpm > 0) {
          fanCard.setPill('Active', 'cpufreq-pill-active');
          const perFan = t.fanRpms.map((r, i) => `Fan ${i + 1}: ${r}`).join(' · ');
          const duty = t.fanDutyPct !== null && t.fanDutyPct > 0 ? ` · ${t.fanDutyPct}%` : '';
          fanCard.subLbl.label = `${perFan} RPM${duty}`;
        } else {
          fanCard.setPill('Idle', 'cpufreq-pill-idle');
          fanCard.subLbl.label = `${t.fanRpms.length} fan channel${t.fanRpms.length > 1 ? 's' : ''} stopped`;
        }
      } else {
        fanCard.heroLbl.label = 'N/A';
        fanCard.setPill('No Sensor', 'cpufreq-pill-idle');
        fanCard.subLbl.label = 'No hwmon fan sensor detected';
      }

      return GLib.SOURCE_CONTINUE;
    };

    refreshModeBanner();
    refreshLiveCards();
    let liveTimerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 2, refreshLiveCards);

    // 1. Control & Panel Appearance
    const generalGroup = new Adw.PreferencesGroup({
      title: esc('Control & Panel Appearance'),
      description: 'Manage profile override behavior and customize the panel telemetry font, size, weight, and color.',
    });
    page.add(generalGroup);

    const enabledRow = new Adw.SwitchRow({
      title: 'Enable Custom Profile Override',
      subtitle: 'Turn off to disable custom limits and return to system default power management.',
    });
    settings.bind('enabled', enabledRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    addHelpButton(
      enabledRow,
      'Enable Custom Profile Override',
      'When enabled, your selected custom profile overrides system defaults. Turning it off immediately restores original RAPL/GPU/Turbo settings and triggers TLP if installed.',
    );
    generalGroup.add(enabledRow);

    const disableRow = new Adw.ActionRow({
      title: esc('Disable & Return to System Default'),
      subtitle: 'Restores original power limits, GPU clocks, and TLP defaults immediately.',
    });
    const disableRowBtn = new Gtk.Button({
      label: 'Disable Now',
      valign: Gtk.Align.CENTER,
      css_classes: ['destructive-action'],
    });
    disableRowBtn.connect('clicked', () => {
      settings.set_boolean('enabled', false);
    });
    settings.bind('enabled', disableRowBtn, 'sensitive', Gio.SettingsBindFlags.GET);
    disableRow.add_suffix(disableRowBtn);
    addHelpButton(
      disableRow,
      'Return to System Default',
      'Turns off custom profile enforcement and runs the helper restore path so your distro power manager (TLP / firmware) regains full control.',
    );
    generalGroup.add(disableRow);

    const panelRow = new Adw.SwitchRow({
      title: 'Show Telemetry Text in Panel',
      subtitle: 'Displays live CPU frequency, usage, RAM, temperature, and fan speed in the panel bar.',
    });
    settings.bind('show-panel-label', panelRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    addHelpButton(
      panelRow,
      'Panel Telemetry Text',
      'When turned off, no text is shown in the panel bar—only the small indicator icon when active. Live telemetry remains visible in Quick Settings.',
    );
    generalGroup.add(panelRow);

    const panelCpuUsageRow = new Adw.SwitchRow({
      title: 'Show CPU Usage (%) in Panel Label',
      subtitle: 'Includes live CPU utilization percentage next to clock frequency.',
    });
    settings.bind('show-panel-cpu-usage', panelCpuUsageRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    addHelpButton(
      panelCpuUsageRow,
      'Panel CPU Usage Percentage',
      'Shows CPU load percentage (e.g. 0.94G (12%)) in the panel telemetry readout.',
    );
    generalGroup.add(panelCpuUsageRow);

    const panelRamRow = new Adw.SwitchRow({
      title: 'Show System RAM in Panel Label',
      subtitle: 'Includes live system memory usage in the panel bar.',
    });
    settings.bind('show-panel-ram', panelRamRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    addHelpButton(
      panelRamRow,
      'Panel System RAM Display',
      'Controls whether system memory usage appears in the panel bar.',
    );
    generalGroup.add(panelRamRow);

    const ramFmtModel = Gtk.StringList.new(RAM_FORMAT_OPTIONS.map(o => o.label));
    const curRamFmt = sanitizeRamFormat(settings.get_string('panel-ram-format'));
    const curRamFmtIdx = Math.max(0, RAM_FORMAT_OPTIONS.findIndex(o => o.value === curRamFmt));
    const ramFmtRow = new Adw.ComboRow({
      title: 'Panel RAM Format',
      subtitle: 'Choose how RAM usage is formatted in the panel bar',
      model: ramFmtModel,
      selected: curRamFmtIdx,
    });
    let updatingRamFmtUi = false;
    ramFmtRow.connect('notify::selected', () => {
      if (updatingRamFmtUi) return;
      const chosen = RAM_FORMAT_OPTIONS[ramFmtRow.selected]?.value || 'pct';
      if (settings.get_string('panel-ram-format') !== chosen)
        settings.set_string('panel-ram-format', chosen);
    });
    addHelpButton(
      ramFmtRow,
      'Panel RAM Format',
      'Choose Percentage (RAM 25%), Used GiB (RAM 8.0G), or Used + % (RAM 8.0G (25%)).',
    );
    generalGroup.add(ramFmtRow);

    const panelFanRow = new Adw.SwitchRow({
      title: 'Show Fan Speed in Panel Label',
      subtitle: 'Includes live fan RPM next to CPU frequency and temperature in the panel.',
    });
    settings.bind('show-panel-fan', panelFanRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    addHelpButton(
      panelFanRow,
      'Panel Fan Speed Display',
      'Controls whether the panel label shows fan RPM (e.g. 0 RPM when idle or 2175 RPM when spinning).',
    );
    generalGroup.add(panelFanRow);

    // Panel Font Color
    const colorRow = new Adw.ActionRow({
      title: 'Panel Font Color',
      subtitle: 'Default is white (#FFFFFF). Changes apply immediately.',
    });
    const colorDialog = new Gtk.ColorDialog({
      title: 'Choose Panel Font Color',
      with_alpha: false,
    });
    const colorBtn = new Gtk.ColorDialogButton({
      dialog: colorDialog,
      valign: Gtk.Align.CENTER,
      rgba: parseHexToRgba(settings.get_string('panel-text-color')),
    });
    let updatingColorUi = false;
    colorBtn.connect('notify::rgba', () => {
      if (updatingColorUi) return;
      const hex = rgbaToHex(colorBtn.rgba);
      if (settings.get_string('panel-text-color') !== hex)
        settings.set_string('panel-text-color', hex);
    });
    const resetColorBtn = new Gtk.Button({
      icon_name: 'edit-undo-symbolic',
      tooltip_text: 'Reset to White (#FFFFFF)',
      valign: Gtk.Align.CENTER,
      css_classes: ['flat'],
    });
    resetColorBtn.connect('clicked', () => {
      settings.set_string('panel-text-color', '#ffffff');
    });
    const colorBox = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
    colorBox.append(colorBtn);
    colorBox.append(resetColorBtn);
    colorRow.add_suffix(colorBox);
    addHelpButton(
      colorRow,
      'Panel Font Color',
      'Sets the text color of the CPU clock, temperature, and fan RPM readout in the panel bar. Defaults to white (#FFFFFF).',
    );
    generalGroup.add(colorRow);

    // Panel Font Family
    const fontRow = new Adw.ActionRow({
      title: 'Panel Font Family',
      subtitle: 'Empty uses the GNOME Shell default font.',
    });
    const fontDialog = new Gtk.FontDialog({title: 'Choose Panel Font Family'});
    const fontBtn = new Gtk.FontDialogButton({
      dialog: fontDialog,
      level: Gtk.FontLevel.FAMILY,
      valign: Gtk.Align.CENTER,
    });
    const syncFontBtnFromSettings = () => {
      const fam = sanitizeFontFamily(settings.get_string('panel-font-family'));
      fontRow.subtitle = esc(fam ? `Current: ${fam}` : 'Current: GNOME System Default');
      fontBtn.font_desc = Pango.FontDescription.from_string(fam || 'Sans');
    };
    let updatingFontUi = false;
    syncFontBtnFromSettings();
    fontBtn.connect('notify::font-desc', () => {
      if (updatingFontUi) return;
      const fam = sanitizeFontFamily(fontBtn.font_desc?.get_family() || '');
      if (settings.get_string('panel-font-family') !== fam)
        settings.set_string('panel-font-family', fam);
    });
    const resetFontBtn = new Gtk.Button({
      icon_name: 'edit-undo-symbolic',
      tooltip_text: 'Reset to System Default Font',
      valign: Gtk.Align.CENTER,
      css_classes: ['flat'],
    });
    resetFontBtn.connect('clicked', () => {
      settings.set_string('panel-font-family', '');
    });
    const fontBox = new Gtk.Box({spacing: 6, valign: Gtk.Align.CENTER});
    fontBox.append(fontBtn);
    fontBox.append(resetFontBtn);
    fontRow.add_suffix(fontBox);
    addHelpButton(
      fontRow,
      'Panel Font Family',
      'Selects any installed font family (e.g. JetBrains Mono, Inter, Ubuntu Sans) for the panel readout. Click Undo to revert to the system UI font.',
    );
    generalGroup.add(fontRow);

    // Panel Font Size
    const fontSizeRow = new Adw.SpinRow({
      title: 'Panel Font Size (px)',
      subtitle: 'Range: 8–28 px (default: 12 px)',
      adjustment: new Gtk.Adjustment({
        lower: 8,
        upper: 28,
        step_increment: 1,
        value: sanitizeFontSize(settings.get_int('panel-font-size')),
      }),
    });
    settings.bind('panel-font-size', fontSizeRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    addHelpButton(
      fontSizeRow,
      'Panel Font Size',
      'Adjusts the pixel font size of the telemetry readout in the panel bar.',
    );
    generalGroup.add(fontSizeRow);

    // Panel Font Weight
    const weightModel = Gtk.StringList.new(FONT_WEIGHT_OPTIONS.map(o => o.label));
    const curWeight = sanitizeFontWeight(settings.get_string('panel-font-weight'));
    const curWeightIdx = Math.max(0, FONT_WEIGHT_OPTIONS.findIndex(o => o.value === curWeight));
    const fontWeightRow = new Adw.ComboRow({
      title: 'Panel Font Weight',
      subtitle: 'Controls thickness of the panel telemetry numbers',
      model: weightModel,
      selected: curWeightIdx,
    });
    let updatingWeightUi = false;
    fontWeightRow.connect('notify::selected', () => {
      if (updatingWeightUi) return;
      const chosen = FONT_WEIGHT_OPTIONS[fontWeightRow.selected]?.value || '600';
      if (settings.get_string('panel-font-weight') !== chosen)
        settings.set_string('panel-font-weight', chosen);
    });
    addHelpButton(
      fontWeightRow,
      'Panel Font Weight',
      'Changes the CSS weight (300 Light to 800 ExtraBold) of the panel telemetry text.',
    );
    generalGroup.add(fontWeightRow);

    // Reserve Fixed Panel Width
    const fixedWidthRow = new Adw.SwitchRow({
      title: 'Reserve Fixed Panel Width',
      subtitle: 'Prevents the taskbar from shifting horizontally when digits change.',
    });
    settings.bind('panel-fixed-width', fixedWidthRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    addHelpButton(
      fixedWidthRow,
      'Reserve Fixed Panel Width',
      'Locks a minimum pixel width for the panel telemetry readout so the panel stays still when numbers change from 1 to 2+ digits. Turn off to hug text width tightly.',
    );
    generalGroup.add(fixedWidthRow);

    const minWidthRow = new Adw.SpinRow({
      title: 'Panel Reserved Width (px)',
      subtitle: 'Adjust minimum width (60–450 px) to match your font size and visible items',
      adjustment: new Gtk.Adjustment({
        lower: 60,
        upper: 450,
        step_increment: 5,
        value: sanitizePanelMinWidth(settings.get_int('panel-min-width')),
      }),
    });
    settings.bind('panel-min-width', minWidthRow, 'value', Gio.SettingsBindFlags.DEFAULT);
    settings.bind('panel-fixed-width', minWidthRow, 'sensitive', Gio.SettingsBindFlags.GET);
    addHelpButton(
      minWidthRow,
      'Panel Reserved Width (px)',
      'Minimum width reserved for the panel label in pixels. Set it slightly wider than your widest normal reading (e.g. 160–220 px) to prevent taskbar jitter without wasting space.',
    );
    generalGroup.add(minWidthRow);

    const reapplyRow = new Adw.SwitchRow({
      title: 'Auto Re-apply on Charger / Resume',
      subtitle: 'Prevents system power daemons from overwriting your profile on AC/battery or resume events.',
    });
    settings.bind('reapply-on-power', reapplyRow, 'active', Gio.SettingsBindFlags.DEFAULT);
    addHelpButton(
      reapplyRow,
      'Auto Re-apply on Charger / Resume',
      'When plugging/unplugging the charger or waking from sleep, system tools like TLP may reset sysfs limits. Enabling this waits 2.5s and re-applies your active custom profile.',
    );
    generalGroup.add(reapplyRow);

    // 2. Custom Profiles List
    const addBtn = new Gtk.Button({
      label: 'Add Profile',
      icon_name: 'list-add-symbolic',
      valign: Gtk.Align.CENTER,
      css_classes: ['suggested-action'],
    });

    const profilesGroup = new Adw.PreferencesGroup({
      title: 'Custom Profiles',
      description: 'Create, edit, or activate profiles independently from system power modes.',
      header_suffix: addBtn,
    });
    page.add(profilesGroup);

    const profileRows = [];

    const rebuildProfilesUI = () => {
      for (const row of profileRows)
        profilesGroup.remove(row);
      profileRows.length = 0;

      const profiles = loadProfiles(settings);
      const activeId = settings.get_string('active-profile-id');

      profiles.forEach(prof => {
        const isActive = prof.id === activeId;
        const expander = new Adw.ExpanderRow({
          title: esc(prof.name),
          subtitle: esc(`${isActive ? 'Selected · ' : ''}${formatProfileSummary(prof)}`),
        });

        const updateHeader = updated => {
          const curActive = settings.get_string('active-profile-id') === updated.id;
          expander.title = esc(updated.name);
          expander.subtitle = esc(
            `${curActive ? 'Selected · ' : ''}${formatProfileSummary(updated)}`,
          );
          refreshModeBanner();
        };

        const commitEdit = mutator => {
          const latest = loadProfiles(settings);
          const pos = latest.findIndex(x => x.id === prof.id);
          if (pos === -1) return;
          mutator(latest[pos]);
          const saved = saveProfiles(settings, latest);
          prof = saved[pos];
          updateHeader(prof);
        };

        // Profile Name
        const nameRow = new Adw.EntryRow({title: 'Profile Name', text: prof.name});
        nameRow.connect('changed', () => {
          const val = nameRow.text.trim();
          if (val) commitEdit(p => { p.name = val; });
        });
        addHelpButton(
          nameRow,
          'Profile Name',
          'Display name shown in the Quick Settings dropdown menu (e.g., Silent, Coding, Compile).',
        );
        expander.add_row(nameRow);

        // Min CPU Freq
        const minRow = new Adw.SpinRow({
          title: 'CPU Min Frequency (MHz)',
          adjustment: new Gtk.Adjustment({
            lower: caps.cpuMinMhz,
            upper: Math.max(caps.cpuMinMhz + 500, Math.min(4000, caps.cpuMaxMhz)),
            step_increment: 100,
            value: Math.max(caps.cpuMinMhz, prof.minMhz),
          }),
        });
        minRow.connect('notify::value', () => {
          const v = Math.round(minRow.value);
          commitEdit(p => {
            p.minMhz = v;
            if (p.maxMhz < v) {
              p.maxMhz = v;
              maxRow.value = v;
            }
          });
        });
        addHelpButton(
          minRow,
          'CPU Minimum Frequency',
          'Lowest clock frequency allowed when idle. Keeping this at the hardware minimum lowers idle power draw and temperatures.',
        );
        expander.add_row(minRow);

        // Max CPU Freq
        const maxRow = new Adw.SpinRow({
          title: 'CPU Max Frequency (MHz)',
          subtitle: esc(`Current hardware ceiling: ${caps.cpuMinMhz}–${caps.cpuMaxMhz} MHz (higher with Turbo/Boost On)`),
          adjustment: new Gtk.Adjustment({
            lower: caps.cpuMinMhz,
            upper: Math.max(caps.cpuMaxMhz, 5200),
            step_increment: 100,
            value: Math.max(caps.cpuMinMhz, prof.maxMhz),
          }),
        });
        maxRow.connect('notify::value', () => {
          const v = Math.round(maxRow.value);
          commitEdit(p => {
            p.maxMhz = v;
            if (p.minMhz > v) {
              p.minMhz = v;
              minRow.value = v;
            }
          });
        });
        addHelpButton(
          maxRow,
          'CPU Maximum Frequency',
          'Upper clock limit for all CPU cores. Lowering this ceiling during light work reduces heat spikes and keeps fans quieter.',
        );
        expander.add_row(maxRow);

        // Turbo Boost
        const turboRow = new Adw.SwitchRow({
          title: 'CPU Turbo / Boost',
          subtitle: 'Off = cool and quiet · On = allows boost clocks above base frequency',
          active: prof.turbo,
        });
        turboRow.connect('notify::active', () => {
          commitEdit(p => { p.turbo = turboRow.active; });
        });
        addHelpButton(
          turboRow,
          'CPU Turbo / Boost',
          'Disabling Turbo/Boost removes high-voltage boost spikes above base frequency, which helps prevent sudden fan ramp-ups.',
        );
        expander.add_row(turboRow);

        // EPP
        const eppModel = Gtk.StringList.new(EPP_VALUES);
        const eppRow = new Adw.ComboRow({
          title: 'Energy Performance Preference (EPP)',
          subtitle: 'Controls how aggressively CPU scales toward Max Frequency (power = coolest)',
          model: eppModel,
          selected: Math.max(0, EPP_VALUES.indexOf(prof.epp)),
        });
        eppRow.connect('notify::selected', () => {
          const chosen = EPP_VALUES[eppRow.selected] || 'balance_power';
          commitEdit(p => { p.epp = chosen; });
        });
        addHelpButton(
          eppRow,
          'Energy Performance Preference (EPP)',
          'Hints CPU hardware P-states how aggressively to boost:\n• power: avoids boosting unless needed and drops back quickly (coolest & quietest)\n• balance_power: balanced favoring efficiency\n• balance_performance: faster ramp-up for responsive apps\n• performance: targets Max Frequency aggressively (warmest)\n• default: lets firmware/hardware choose',
        );
        expander.add_row(eppRow);

        // RAPL PL1
        const raplRow = new Adw.SpinRow({
          title: 'Package Power Cap PL1 (Watts)',
          subtitle: '0 = System default · Lower limits (e.g. 8–15W) curb heat spikes',
          adjustment: new Gtk.Adjustment({lower: 0, upper: 120, step_increment: 1, value: prof.raplW}),
        });
        raplRow.connect('notify::value', () => {
          const v = Math.round(raplRow.value);
          commitEdit(p => { p.raplW = v; });
        });
        addHelpButton(
          raplRow,
          'Package Power Cap (RAPL PL1)',
          'Caps SoC package power via Intel RAPL (both MSR and MMIO interfaces) in Watts. Set 0 to restore the system default power limits.',
        );
        expander.add_row(raplRow);

        // GPU Max Freq
        const gpuMaxRow = new Adw.SpinRow({
          title: 'GPU Max Frequency (MHz)',
          subtitle: esc(
            caps.hasGpuFreq
              ? `0 = Hardware max (${caps.gpuMaxMhz} MHz) · Range: ${caps.gpuMinMhz}–${caps.gpuMaxMhz} MHz`
              : '0 = System default (supported Intel GPU freq sysfs not detected)',
          ),
          adjustment: new Gtk.Adjustment({
            lower: 0,
            upper: Math.max(caps.gpuMaxMhz, 2000),
            step_increment: 50,
            value: prof.gpuMaxMhz,
          }),
        });
        gpuMaxRow.connect('notify::value', () => {
          let v = Math.round(gpuMaxRow.value);
          if (v > 0 && v < caps.gpuMinMhz) v = caps.gpuMinMhz;
          commitEdit(p => { p.gpuMaxMhz = v; });
        });
        addHelpButton(
          gpuMaxRow,
          'GPU Maximum Frequency',
          'Caps supported Intel integrated GPU tile frequencies. Useful on multi-monitor desktops to limit GPU heat while keeping desktop rendering smooth. Set 0 for hardware max.',
        );
        expander.add_row(gpuMaxRow);

        // GPU Power Profile
        const gpuProfModel = Gtk.StringList.new(GPU_PROFILE_VALUES);
        const gpuProfRow = new Adw.ComboRow({
          title: 'GPU Power Profile',
          model: gpuProfModel,
          selected: Math.max(0, GPU_PROFILE_VALUES.indexOf(prof.gpuProfile)),
        });
        gpuProfRow.connect('notify::selected', () => {
          const chosen = GPU_PROFILE_VALUES[gpuProfRow.selected] || 'power_saving';
          commitEdit(p => { p.gpuProfile = chosen; });
        });
        addHelpButton(
          gpuProfRow,
          'GPU Power Profile',
          '• power_saving: lowers idle GPU floor and cuts power draw on external displays (when supported by kernel driver)\n• base: standard GPU frequency scaling',
        );
        expander.add_row(gpuProfRow);

        // Actions
        const actionRow = new Adw.ActionRow({title: 'Profile Actions'});
        const btnBox = new Gtk.Box({spacing: 8, valign: Gtk.Align.CENTER});

        const activateBtn = new Gtk.Button({label: 'Activate Now', css_classes: ['suggested-action']});
        activateBtn.connect('clicked', () => {
          settings.set_string('active-profile-id', prof.id);
          settings.set_boolean('enabled', true);
          rebuildProfilesUI();
        });

        const deleteBtn = new Gtk.Button({
          label: 'Delete',
          css_classes: ['destructive-action'],
          sensitive: profiles.length > 1,
        });
        deleteBtn.connect('clicked', () => {
          const remaining = loadProfiles(settings).filter(x => x.id !== prof.id);
          if (remaining.length === 0) return;
          saveProfiles(settings, remaining);
          if (settings.get_string('active-profile-id') === prof.id)
            settings.set_string('active-profile-id', remaining[0].id);
          rebuildProfilesUI();
        });

        btnBox.append(activateBtn);
        btnBox.append(deleteBtn);
        actionRow.add_suffix(btnBox);
        expander.add_row(actionRow);

        profilesGroup.add(expander);
        profileRows.push(expander);
      });
    };

    addBtn.connect('clicked', () => {
      const list = loadProfiles(settings);
      const n = list.length + 1;
      const added = normalizeProfile({
        id: `custom-${Date.now()}`,
        name: `Custom ${n}`,
        minMhz: caps.cpuMinMhz,
        maxMhz: Math.min(caps.cpuMaxMhz, 1800),
        turbo: false,
        epp: 'balance_power',
        raplW: 12,
        gpuMaxMhz: caps.hasGpuFreq ? Math.min(caps.gpuMaxMhz, 900) : 0,
        gpuProfile: 'power_saving',
      });
      list.push(added);
      saveProfiles(settings, list);
      rebuildProfilesUI();
    });

    rebuildProfilesUI();

    // 3. System Helper Installer
    const helperGroup = new Adw.PreferencesGroup({
      title: 'System Helper (Root + Polkit)',
      description: 'Required once so Quick Settings can update CPU, RAPL, and GPU sysfs without password prompts.',
    });
    page.add(helperGroup);

    const statusRow = new Adw.ActionRow();
    const installBtn = new Gtk.Button({
      label: 'Install Now',
      valign: Gtk.Align.CENTER,
      css_classes: ['suggested-action'],
    });

    const refreshHelperStatus = () => {
      const ok =
        GLib.file_test(CTL_BIN, GLib.FileTest.IS_EXECUTABLE) &&
        GLib.file_test(POLKIT_FILE, GLib.FileTest.EXISTS);
      statusRow.title = ok ? 'System Helper Installed' : 'Helper Not Installed Yet';
      statusRow.subtitle = esc(
        ok
          ? `${CTL_BIN} and Polkit policy active`
          : `Click Install Now or run: sudo bash ${this.path}/helper/install-helper.sh`,
      );
      installBtn.label = ok ? 'Reinstall' : 'Install Now';
    };

    installBtn.connect('clicked', () => {
      installBtn.sensitive = false;
      installBtn.label = 'Installing…';
      try {
        const proc = Gio.Subprocess.new(
          ['pkexec', 'bash', `${this.path}/helper/install-helper.sh`],
          Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
        );
        proc.communicate_utf8_async(null, null, (p, res) => {
          installBtn.sensitive = true;
          try {
            p.communicate_utf8_finish(res);
          } catch {
            // Ignore
          }
          refreshHelperStatus();
        });
      } catch {
        installBtn.sensitive = true;
        refreshHelperStatus();
      }
    });

    statusRow.add_suffix(installBtn);
    helperGroup.add(statusRow);
    refreshHelperStatus();

    const watchedIds = [
      settings.connect('changed::enabled', refreshModeBanner),
      settings.connect('changed::active-profile-id', refreshModeBanner),
      settings.connect('changed::profiles', refreshModeBanner),
      settings.connect('changed::panel-text-color', () => {
        updatingColorUi = true;
        colorBtn.rgba = parseHexToRgba(settings.get_string('panel-text-color'));
        updatingColorUi = false;
      }),
      settings.connect('changed::panel-font-family', () => {
        updatingFontUi = true;
        syncFontBtnFromSettings();
        updatingFontUi = false;
      }),
      settings.connect('changed::panel-font-weight', () => {
        updatingWeightUi = true;
        const w = sanitizeFontWeight(settings.get_string('panel-font-weight'));
        const idx = FONT_WEIGHT_OPTIONS.findIndex(o => o.value === w);
        if (idx >= 0) fontWeightRow.selected = idx;
        updatingWeightUi = false;
      }),
      settings.connect('changed::panel-ram-format', () => {
        updatingRamFmtUi = true;
        const f = sanitizeRamFormat(settings.get_string('panel-ram-format'));
        const idx = RAM_FORMAT_OPTIONS.findIndex(o => o.value === f);
        if (idx >= 0) ramFmtRow.selected = idx;
        updatingRamFmtUi = false;
      }),
    ];

    window.connect('close-request', () => {
      if (liveTimerId) {
        GLib.source_remove(liveTimerId);
        liveTimerId = 0;
      }
      for (const id of watchedIds)
        settings.disconnect(id);
      watchedIds.length = 0;
      return false;
    });
  }
}
