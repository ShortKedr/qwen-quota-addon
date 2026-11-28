# Qwen Code quota add-on

[![CI](https://github.com/ShortKedr/qwen-quota-addon/actions/workflows/ci.yml/badge.svg)](https://github.com/ShortKedr/qwen-quota-addon/actions/workflows/ci.yml)

Show your Qwen Chat account’s weekly subscription usage and reset time in the `qwen` terminal footer. This is an unofficial Qwen Code add-on.

## Install

Use Node.js 22.4 or newer, a Qwen Code release that supports command-mode status lines, and Chrome, Edge, or Chromium. The installer selects the settings layout for Qwen Code 0.x or 1.x. The browser must be available locally with a graphical desktop for the initial sign-in.

1. Download and extract [qwen-quota-addon.zip](https://github.com/ShortKedr/qwen-quota-addon/releases/latest/download/qwen-quota-addon.zip), or clone the repository.
2. Close any running Qwen sessions, open a terminal in the extracted or cloned folder, and run `node install.cjs`.
3. Start `qwen` as usual. When prompted in the footer, sign in to Qwen Chat in the browser window and close it.

The installer uses `~/.qwen` by default or the directory set by `QWEN_HOME`. Use `--config-dir PATH` for a different Qwen settings directory. The installed scripts, dedicated browser profile, and quota cache live under `quota` in that directory.

The installer detects Qwen on `PATH`. If you launch Qwen through a shell alias or have multiple versions installed, use `--qwen-major 0` or `--qwen-major 1` to select the layout. Re-run the installer if the path to Node.js changes.

Run `node install.cjs --dry-run` to preview the settings location and check compatibility without writing files. The installer edits the footer and adds quota hooks, preserving unrelated settings, existing hooks, and JSONC comments. It follows a valid `settings.json` symlink and saves the original file once as `quota/settings.before-quota.jsonc` next to the Qwen settings. Keep that backup private.

An existing command footer continues to run, including an existing task timer. If you use a preset footer, add `--replace-preset` to approve switching it to command mode. Uninstall restores the preset.

On 0.x, the footer checks its cache while idle. On 1.x Preview, it updates on normal Qwen activity. Project or administrator settings can override the user footer or disable hooks. The installer leaves a configuration with `disableAllHooks` enabled intact. If the browser is installed in a custom location, set `QWEN_QUOTA_BROWSER` to its executable path before launching Qwen.

The add-on reads quota from the Qwen Chat billing page using its dedicated local browser profile. The profile retains your browser sign-in. The quota cache stores usage, reset time, and refresh state. The add-on has no telemetry or third-party service.

## Uninstall

Run `node install.cjs --uninstall` from the extracted folder, using the same `--config-dir` if specified during installation. The installer removes its hooks and restores the prior footer if its own footer is still active. It retains the dedicated browser profile, quota cache, and settings backup.

## Develop and build a release

Run `npm test` with Node.js 22.4 or newer. The tests use temporary Qwen settings and simulated quota responses.

Run `python scripts/package_zip.py` with Python 3 to create `dist/qwen-quota-addon.zip`. The archive contains the installer, runtime scripts, and documentation.
