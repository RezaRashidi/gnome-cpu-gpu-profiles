UUID := cpu-freq@local.extension
EXT_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)
DIST_DIR := dist
ZIP_FILE := $(DIST_DIR)/$(UUID).zip

SRC_FILES := \
	extension.js \
	prefs.js \
	profiles.js \
	telemetry.js \
	metadata.json \
	stylesheet.css \
	schemas/org.gnome.shell.extensions.cpu-freq-profiles.gschema.xml \
	helper/cpu-freq-ctl \
	helper/com.local.cpufreq.policy \
	helper/install-helper.sh

.PHONY: all compile-schemas install install-helper uninstall pack check clean

all: compile-schemas

compile-schemas:
	glib-compile-schemas schemas/

install: compile-schemas
	mkdir -p "$(EXT_DIR)/schemas" "$(EXT_DIR)/helper"
	install -m 0644 extension.js prefs.js profiles.js telemetry.js metadata.json stylesheet.css "$(EXT_DIR)/"
	install -m 0644 schemas/org.gnome.shell.extensions.cpu-freq-profiles.gschema.xml schemas/gschemas.compiled "$(EXT_DIR)/schemas/"
	install -m 0755 helper/cpu-freq-ctl helper/install-helper.sh "$(EXT_DIR)/helper/"
	install -m 0644 helper/com.local.cpufreq.policy "$(EXT_DIR)/helper/"
	@echo "Installed extension to $(EXT_DIR)"
	@echo "Next: sudo bash \"$(EXT_DIR)/helper/install-helper.sh\""

install-helper:
	sudo bash helper/install-helper.sh

uninstall:
	-gnome-extensions disable "$(UUID)"
	rm -rf "$(EXT_DIR)"
	sudo rm -f /usr/local/bin/cpu-freq-ctl /usr/share/polkit-1/actions/com.local.cpufreq.policy

pack: compile-schemas
	mkdir -p "$(DIST_DIR)"
	rm -f "$(ZIP_FILE)"
	zip -r "$(ZIP_FILE)" $(SRC_FILES) schemas/gschemas.compiled
	@echo "Created release archive: $(ZIP_FILE)"

check:
	node --check extension.js
	node --check prefs.js
	node --check profiles.js
	node --check telemetry.js
	bash -n helper/cpu-freq-ctl
	bash -n helper/install-helper.sh
	glib-compile-schemas --strict schemas/

clean:
	rm -rf "$(DIST_DIR)" schemas/gschemas.compiled
