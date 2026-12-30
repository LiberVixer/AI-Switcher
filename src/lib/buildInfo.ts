import packageInfo from "../../package.json" with { type: "json" };
import codexSwitcherBase from "../../codex-switcher-base.json" with { type: "json" };

export { codexSwitcherBase };
export const appVersion = packageInfo.version;
export const releaseTitle = `AI Switcher ${appVersion} (CS ${codexSwitcherBase.version})`;
