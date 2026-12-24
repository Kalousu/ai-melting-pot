import { homedir } from "node:os";
import { join } from "node:path";

export function ampHome(): string {
  return process.env.AMP_HOME ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "amp");
}

const isWindows = () => process.platform === "win32";
const localAppData = () => process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local");

export const paths = {
  config: () => join(ampHome(), "config.json"),
  token: () => join(ampHome(), "token"),
  outbox: () => join(ampHome(), "outbox"),
  state: () => join(ampHome(), "state"),
  context: () => join(ampHome(), "context"),
  log: () => join(ampHome(), "connector.log"),
  versions: () =>
    process.env.AMP_HOME
      ? join(process.env.AMP_HOME, "versions")
      : isWindows()
        ? join(localAppData(), "amp")
        : join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "amp"),
  bin: () =>
    process.env.AMP_HOME ? join(process.env.AMP_HOME, "bin") : isWindows() ? join(localAppData(), "amp", "bin") : join(homedir(), ".local", "bin"),
};

export function claudeSettingsPath(): string {
  return process.env.AMP_CLAUDE_SETTINGS ?? join(process.env.HOME ?? homedir(), ".claude", "settings.json");
}
