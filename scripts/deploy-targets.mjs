import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ACTIVE_PROFILE_FILE = join(__dirname, ".active-deploy-profile");

/**
 * Primary is always mnchaudhry. Deploy (secondary) is the Vercel mirror and
 * can be toggled when a Vercel/GitHub account hits its free-tier limits.
 *
 *   npm run pipeline -- set-deploy nch101
 *   or SECURO_DEPLOY_PROFILE=nch101
 */
export const PRIMARY = {
  key: "mnchaudhry",
  remote: "origin",
  user: "mnchaudhry",
  repo: "mnchaudhry/securo",
  sshUrl: "git@mnc.github.com:mnchaudhry/securo.git",
};

/** The open-source project this repo is forked from. Fetched only, never pushed. */
export const UPSTREAM = {
  remote: "upstream",
  repo: "securo-finance/securo",
  url: "https://github.com/securo-finance/securo.git",
};

export const DEPLOY_PROFILES = {
  nch101: {
    key: "nch101",
    remote: "deploy",
    user: "naumanchaudhry101",
    repo: "naumanchaudhry101/securo",
    sshUrl: "git@nch101.github.com:naumanchaudhry101/securo.git",
    authorName: "naumanchaudhry101",
    authorEmail: "191756433+naumanchaudhry101@users.noreply.github.com",
  },
};

export const DEFAULT_DEPLOY_PROFILE = "nch101";

export function listDeployProfiles() {
  return Object.keys(DEPLOY_PROFILES);
}

function assertProfile(key, source) {
  if (!DEPLOY_PROFILES[key]) {
    throw new Error(
      `Unknown deploy profile "${key}" (${source}). Valid: ${listDeployProfiles().join(", ")}`
    );
  }
  return key;
}

export function resolveActiveDeployKey() {
  const fromEnv = process.env.SECURO_DEPLOY_PROFILE?.trim();
  if (fromEnv) return assertProfile(fromEnv, "SECURO_DEPLOY_PROFILE");

  if (existsSync(ACTIVE_PROFILE_FILE)) {
    const fromFile = readFileSync(ACTIVE_PROFILE_FILE, "utf-8").trim();
    if (fromFile) return assertProfile(fromFile, "scripts/.active-deploy-profile");
  }

  return DEFAULT_DEPLOY_PROFILE;
}

export function getActiveDeployProfile() {
  return DEPLOY_PROFILES[resolveActiveDeployKey()];
}

export function setActiveDeployProfile(key) {
  assertProfile(key, "set-deploy");
  writeFileSync(ACTIVE_PROFILE_FILE, `${key}\n`, "utf-8");
  return DEPLOY_PROFILES[key];
}
