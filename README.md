# GNOME CPU & GPU Frequency Profiles

**A GNOME Shell (45–49) Quick Settings extension and live hardware telemetry suite, specifically engineered and optimized for modern next-generation CPUs (Intel Core Ultra / Meteor Lake / Lunar Lake / Arrow Lake hybrid architectures, and AMD Ryzen `amd_pstate` processors).**

Modern laptops and hybrid SoCs manage power very differently from older generations. Legacy frequency tools often fail to quiet fans or prevent thermal spikes because they only adjust `cpufreq` limits while leaving **MMIO RAPL bursts**, **hardware EPP scaling**, **Turbo voltage spikes**, and **integrated GPU tile floors** wide open.

**GNOME CPU & GPU Frequency Profiles** solves this cleanly from GNOME Quick Settings—independently of your system power daemon (`power-profiles-daemon` or `tlp`)—while giving you a real-time, non-shifting panel readout and a 2×3 live hardware telemetry dashboard.

---

## Why This Extension Is Built for Next-Gen CPUs

1. **Dual RAPL Enforcement (MSR + MMIO):**
   Modern Intel mobile SoCs expose two separate power cap interfaces under `/sys/class/powercap/`: `intel-rapl:0` (MSR) and `intel-rapl-mmio:0` (MMIO). Many Linux tools only cap MSR, allowing short MMIO bursts to spike power and trigger fan ramp-ups anyway. This extension's root helper enforces matching PL1/PL2 caps across **both** interfaces simultaneously—and automatically snapshots and restores your hardware's exact factory defaults when disabled.
2. **Hardware EPP (`energy_performance_preference`) + Clock Ceilings:**
   Instead of fighting hardware P-states with legacy userspace governors, profiles directly tune hardware EPP (`power`, `balance_power`, `balance_performance`, `performance`, `default`) alongside per-policy `scaling_min_freq` / `scaling_max_freq` clamping across hybrid P-core and E-core/LP-E-core policies.
3. **Turbo / Boost Control (Intel & AMD):**
   Supports both Intel `intel_pstate/no_turbo` and generic/AMD `cpufreq/boost`, letting you eliminate high-voltage boost spikes with one toggle while keeping high-load profiles ready for compilation or heavy multitasking.
4. **Integrated GPU Tile Frequency & Power Profile Tuning:**
   Automatically discovers Intel DRM tile frequency paths (`/sys/class/drm/card*/device/tile*/gt*/freq*`), allowing you to cap render/media tile ceilings and switch `power_saving` vs `base` profiles—ideal for keeping multi-monitor setups cool and silent.
5. **Power-Manager Coexistence & Auto Re-apply:**
   Works cleanly alongside **TLP** or **power-profiles-daemon**. Whenever you toggle a profile off (**Disable Override**), original RAPL, Turbo, and GPU limits are restored and `tlp start` is triggered if installed. An optional **Auto Re-apply on Charger / Resume** watcher restores your active custom profile 2.5 seconds after AC/battery transitions or suspend wakeups.

---

## Key Features

### Quick Settings Integration
- **One-Click Toggle & Profile Switcher:** Switch between built-in or custom profiles directly from GNOME Quick Settings, or click **Disable Override (System Default)** inside the dropdown to revert cleanly.
- **Live Menu Stats:** Displays live CPU clock, CPU usage %, active cap, GPU clock, Turbo state, RAM usage, PL1 cap, kernel temperatures, and cooling fan RPMs inside the Quick Settings dropdown.

### Live 2×3 Hardware Telemetry Dashboard (Preferences)
Updated every 2 seconds directly from Linux kernel sysfs/procfs:
- **CPU Frequency:** Average clock across active policies, frequency ceiling, Turbo/Boost badge, and EPP policy.
- **CPU Usage:** Real-time aggregate utilization percentage from `/proc/stat` with Low/Moderate/High load indicators.
- **System RAM:** Used vs. total GiB, utilization percentage, available memory, and Swap usage from `/proc/meminfo`.
- **GPU & Package Power:** Live integrated GPU clock, max cap, GPU power profile, and RAPL PL1 wattage cap.
- **Temperatures:** Live readings from `coretemp` / `k10temp` / `zenpower`, `acpitz` board zones, `iwlwifi`, and `nvme`.
- **Cooling Fans:** Live per-fan RPM and PWM duty cycle from `hwmon` (`fan*_input`, `pwm1`), showing `Idle` vs. `Active` state cleanly.

### Highly Customizable Panel Telemetry Bar
- **Toggle Individual Metrics:** Independently enable/disable the panel readout, CPU usage percentage, System RAM (with **Percentage**, **Used GiB**, or **Used + %** formats), and fan RPM.
- **Fixed Reserved Width (Zero Taskbar Jitter):** Enable **Reserve Fixed Panel Width** and fine-tune **Panel Reserved Width (px)** (`60–450 px`) with tabular monospace numerals (`tnum`) so changing digits never shift surrounding taskbar icons.
- **Full Typography & Color Control:** Customize **Font Family** (`Gtk.FontDialogButton`), **Font Weight** (`300 Light` to `800 ExtraBold`), **Font Size** (`8–28 px`), and **Font Color** (defaults to `#FFFFFF` with a native color picker and one-click reset).

---

## Built-In Default Profiles

| Profile | CPU Min–Max | Turbo / Boost | EPP | RAPL PL1 | GPU Cap / Profile | Ideal Use Case |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Silent (Low Heat)** | `400–1500 MHz` | Off | `power` | `10W` | `900 MHz` / `power_saving` | Web browsing, coding, silent battery/AC work |
| **Cool Balanced** | `400–2200 MHz` | Off | `balance_power` | `15W` | `1200 MHz` / `power_saving` | Everyday multitasking with low fan noise |
| **Full Boost** | `400–4800 MHz` | On | `balance_performance` | System Default | Max / `base` | Compiling, heavy workloads, maximum throughput |

All profile limits, bounds, and names can be customized, created, or deleted from **Manage Profiles…**—with dynamic hardware range detection based on your CPU and GPU sysfs capabilities.

---

## Security & Privilege Model

GNOME Shell extensions run inside the user session without root privileges. Rather than running background root daemons or weakening permissions on `/sys`, this extension uses a **minimal, validated Bash helper** installed to `/usr/local/bin/cpu-freq-ctl` paired with a strict **PolicyKit (`polkit`)** rule (`/usr/share/polkit-1/actions/com.local.cpufreq.policy`):
- Every numeric argument (CPU kHz, RAPL Watts, GPU MHz) and enum (`epp`, `turbo`, `gpu_profile`) is strictly regex-validated and clamped before any sysfs write occurs.
- Only active local desktop sessions (`allow_active = yes`) are permitted to invoke `/usr/local/bin/cpu-freq-ctl` via `pkexec`.
- Telemetry reading in `extension.js` and `prefs.js` is 100% unprivileged and read-only.

---

## Compatibility

- **GNOME Shell:** `45`, `46`, `47`, `48`, `49` (GTK4 / libadwaita Preferences UI)
- **CPUs:**
  - Intel Core Ultra (Series 1 / Series 2) & Core 12th–14th Gen (`intel_pstate`, `intel-rapl`, `intel-rapl-mmio`)
  - AMD Ryzen (`amd_pstate` / `acpi-cpufreq` with `cpufreq/boost` and `k10temp`/`zenpower`)
- **GPUs (Optional):** Intel i915 / Xe integrated GPU frequency & power-profile sysfs
- **Sensors (Optional):** Standard Linux `/sys/class/hwmon` interfaces (`coretemp`, `k10temp`, `acpitz`, `iwlwifi`, `nvme`, `fan*_input`, `pwm1`)

---

## Installation

### Option 1: Install from Source

```bash
git clone https://github.com/RezaRashidi/gnome-cpu-gpu-profiles.git
cd gnome-cpu-gpu-profiles
make install
```

Then:
1. **Reload GNOME Shell:**
   - **X11:** Press `Alt+F2`, type `r`, and press `Enter`.
   - **Wayland:** Log out and log back in.
2. **Enable the extension:**
   ```bash
   gnome-extensions enable cpu-freq@local.extension
   ```
3. **Install the one-time root helper + Polkit policy** (or click **Install System Helper (1-Time)…** directly in Quick Settings / Preferences):
   ```bash
   make install-helper
   ```

### Option 2: Install from Release Zip

Download `cpu-freq@local.extension.zip` from [GitHub Releases](https://github.com/RezaRashidi/gnome-cpu-gpu-profiles/releases):

```bash
mkdir -p ~/.local/share/gnome-shell/extensions/cpu-freq@local.extension
unzip cpu-freq@local.extension.zip -d ~/.local/share/gnome-shell/extensions/cpu-freq@local.extension
glib-compile-schemas ~/.local/share/gnome-shell/extensions/cpu-freq@local.extension/schemas/
gnome-extensions enable cpu-freq@local.extension
sudo bash ~/.local/share/gnome-shell/extensions/cpu-freq@local.extension/helper/install-helper.sh
```

---

## Building & Packaging for Release

Verify JS syntax, shell scripts, and GSettings schema compilation, then build the release archive:

```bash
make check
make pack
```

This generates `dist/cpu-freq@local.extension.zip`.

---

## Repository Structure

```text
├── extension.js                 # Quick Settings indicator, toggle menu, power monitors
├── prefs.js                     # GTK4 / Libadwaita 2x3 dashboard & profile/panel settings
├── profiles.js                  # Profile defaults, validation, and sanitization helpers
├── telemetry.js                 # Kernel sysfs/procfs readers (CPU, RAM, GPU, Temps, Fans)
├── metadata.json                # GNOME Shell extension metadata (45–49)
├── stylesheet.css               # Panel label & Quick Settings stats styling
├── schemas/
│   └── org.gnome.shell.extensions.cpu-freq-profiles.gschema.xml
├── helper/
│   ├── cpu-freq-ctl             # Validated root sysfs helper (CPU, RAPL MSR+MMIO, GPU)
│   ├── com.local.cpufreq.policy # PolicyKit action definition
│   └── install-helper.sh        # One-time helper installer
└── Makefile                     # Schema compilation, install, uninstall, lint, and zip pack
```

---

## Uninstallation

```bash
make uninstall
```

Or manually:

```bash
gnome-extensions disable cpu-freq@local.extension
rm -rf ~/.local/share/gnome-shell/extensions/cpu-freq@local.extension
sudo rm -f /usr/local/bin/cpu-freq-ctl /usr/share/polkit-1/actions/com.local.cpufreq.policy
```

---

## Troubleshooting

- **Settings window or panel does not reflect newly installed keys after updating:**
  Recompile schemas and reload GNOME Shell (`Alt+F2` → `r` on X11, or re-login on Wayland):
  ```bash
  glib-compile-schemas ~/.local/share/gnome-shell/extensions/cpu-freq@local.extension/schemas/
  ```
- **Panel numbers shift slightly when switching between 1-digit and 3-digit values:**
  Enable **Reserve Fixed Panel Width** in Preferences and increase **Panel Reserved Width (px)** by `10–20 px` to match your font size.
- **No fan RPM shown (`No hwmon fan sensor detected`):**
  Some laptop OEMs do not expose fan tachometers through standard Linux `hwmon` drivers out of the box. All CPU, RAM, GPU, and temperature features still work normally.

---

## License

GPL-3.0-or-later — see [LICENSE](LICENSE).
