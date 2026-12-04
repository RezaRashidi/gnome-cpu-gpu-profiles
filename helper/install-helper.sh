#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
install -m 0755 -o root -g root "$DIR/cpu-freq-ctl" /usr/local/bin/cpu-freq-ctl
install -m 0644 -o root -g root "$DIR/com.local.cpufreq.policy" /usr/share/polkit-1/actions/com.local.cpufreq.policy
echo "INSTALLED_OK: /usr/local/bin/cpu-freq-ctl + /usr/share/polkit-1/actions/com.local.cpufreq.policy"
