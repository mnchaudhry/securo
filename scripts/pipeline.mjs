#!/usr/bin/env node

import { execSync } from "node:child_process";
import process from "node:process";
import {
  PRIMARY,
  UPSTREAM,
  getActiveDeployProfile,
  listDeployProfiles,
  resolveActiveDeployKey,
  setActiveDeployProfile,
} from "./deploy-targets.mjs";

function run(cmd, env = {}) {
  try {
    return execSync(cmd, {
      stdio: "pipe",
      encoding: "utf-8",
      env: { ...process.env, ...env },
    }).trim();
  } catch (error) {
    const stderr = error.stderr?.trim() || "";
    const stdout = error.stdout?.trim() || "";
    const message = stderr || stdout || error.message;
    throw new Error(`Command failed: ${cmd}\n${message}`);
  }
}

function getGhToken(user) {
  try {
    return run(`gh auth token --user ${user}`);
  } catch {
    throw new Error(
      `Could not retrieve GitHub token for account "${user}". Run: gh auth login / gh auth switch -u ${user}`
    );
  }
}

/** Switch the active gh account before primary or deploy GitHub API work. */
function ensureGhUser(user) {
  try {
    run(`gh auth switch -u ${user}`);
  } catch (error) {
    throw new Error(
      `Could not switch gh to "${user}". Run: gh auth login\n${error.message}`
    );
  }
  console.log(`   gh auth switch → ${user}`);
}

function ghAs(user, ghArgs) {
  ensureGhUser(user);
  const token = getGhToken(user);
  return run(`gh ${ghArgs}`, { GH_TOKEN: token });
}

function checkCleanTree() {
  const status = run("git status --porcelain");
  if (status.length > 0) {
    throw new Error(
      "Working tree has uncommitted changes. Please stash or commit before running the pipeline."
    );
  }
}

function getLatestSemver() {
  const tags = run("git tag -l --sort=-v:refname")
    .split("\n")
    .map((t) => t.trim())
    .filter((t) => /^v?\d+\.\d+\.\d+$/.test(t));

  if (tags.length === 0) return null;
  return tags[0].startsWith("v") ? tags[0] : `v${tags[0]}`;
}

/** With no release tag yet, the first release is v1.0.0. */
function bumpVersion(currentTag, bumpType = "patch") {
  if (!currentTag) return "v1.0.0";
  const match = currentTag.match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) throw new Error(`Invalid semver tag: ${currentTag}`);

  let major = parseInt(match[1], 10);
  let minor = parseInt(match[2], 10);
  let patch = parseInt(match[3], 10);

  if (bumpType === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (bumpType === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }

  return `v${major}.${minor}.${patch}`;
}

function remoteExists(name) {
  try {
    run(`git remote get-url ${name}`);
    return true;
  } catch {
    return false;
  }
}

function getPushUrls(remoteName) {
  try {
    return run(`git remote get-url --push --all ${remoteName}`)
      .split("\n")
      .map((u) => u.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function ensureSinglePushUrl(remoteName, url) {
  run(`git remote set-url ${remoteName} ${url}`);
  const pushUrls = getPushUrls(remoteName);
  for (const extra of pushUrls) {
    if (extra === url) continue;
    try {
      run(`git remote set-url --delete --push ${remoteName} ${extra}`);
    } catch {
      // ignore
    }
  }
}

function ensureRemotes() {
  const deploy = getActiveDeployProfile();

  if (!remoteExists(PRIMARY.remote)) {
    run(`git remote add ${PRIMARY.remote} ${PRIMARY.sshUrl}`);
  } else {
    ensureSinglePushUrl(PRIMARY.remote, PRIMARY.sshUrl);
  }

  if (!remoteExists(deploy.remote)) {
    run(`git remote add ${deploy.remote} ${deploy.sshUrl}`);
  } else {
    ensureSinglePushUrl(deploy.remote, deploy.sshUrl);
  }

  // Upstream (securo-finance) is fetch-only and never brings its tags in, so
  // its version tags can't leak into our release numbering or `push --tags`.
  if (!remoteExists(UPSTREAM.remote)) {
    run(`git remote add --no-tags ${UPSTREAM.remote} ${UPSTREAM.url}`);
  }
  run(`git config remote.${UPSTREAM.remote}.tagOpt --no-tags`);
  run(`git remote set-url --push ${UPSTREAM.remote} DISABLED`);

  console.log(
    `📡 Remotes: ${PRIMARY.remote} → ${PRIMARY.repo} | ${deploy.remote} → ${deploy.repo} (profile: ${deploy.key})`
  );
  return deploy;
}

function authorEnvForDeploy(deploy) {
  return {
    GIT_AUTHOR_NAME: deploy.authorName,
    GIT_AUTHOR_EMAIL: deploy.authorEmail,
    GIT_COMMITTER_NAME: deploy.authorName,
    GIT_COMMITTER_EMAIL: deploy.authorEmail,
  };
}

function shortSha(refCmd) {
  try {
    return run(refCmd).split(/\s+/)[0].slice(0, 8);
  } catch {
    return "error";
  }
}

function verifySyncStatus() {
  const deploy = ensureRemotes();
  console.log("\n🔍 Verifying repository sync across primary + active deploy...");
  const branches = ["main", "dev"];
  const rows = [];

  for (const branch of branches) {
    let localSha = "";
    try {
      localSha = run(`git rev-parse refs/heads/${branch}`).slice(0, 8);
    } catch {
      localSha = "missing";
    }

    const primarySha = shortSha(
      `git ls-remote ${PRIMARY.remote} refs/heads/${branch}`
    );
    const deploySha = shortSha(
      `git ls-remote ${deploy.remote} refs/heads/${branch}`
    );

    const inSync =
      localSha === primarySha &&
      primarySha === deploySha &&
      localSha !== "missing" &&
      primarySha !== "error" &&
      deploySha !== "error";

    rows.push({
      branch,
      local: localSha,
      [PRIMARY.key]: primarySha,
      [deploy.key]: deploySha,
      status: inSync ? "✅ SYNCED" : "❌ OUT OF SYNC",
    });
  }

  console.table(rows);
}

function syncAll() {
  checkCleanTree();
  const deploy = ensureRemotes();

  console.log(`🔄 Fetching from ${PRIMARY.remote} and ${deploy.remote}...`);
  run(`git fetch ${PRIMARY.remote}`);
  run(`git fetch ${deploy.remote}`);

  console.log("🚀 Syncing local branches to primary + deploy...");
  run(`git push ${PRIMARY.remote} --all`);
  run(`git push ${deploy.remote} --all`);

  console.log("🏷️  Syncing all tags to primary + deploy...");
  run(`git push ${PRIMARY.remote} --tags`);
  run(`git push ${deploy.remote} --tags`);

  verifySyncStatus();
}

function release(versionArg, bumpType = "patch") {
  checkCleanTree();
  const deploy = ensureRemotes();

  const currentVersion = getLatestSemver();
  let targetVersion = versionArg;

  if (!targetVersion) {
    targetVersion = bumpVersion(currentVersion, bumpType);
  } else if (!targetVersion.startsWith("v")) {
    targetVersion = `v${targetVersion}`;
  }

  console.log(
    `\n📦 Starting release pipeline for ${targetVersion} (current: ${currentVersion ?? "none"}, deploy: ${deploy.key})`
  );

  console.log("1️⃣ Fetching latest refs...");
  run(`git fetch ${PRIMARY.remote}`);
  run(`git fetch ${deploy.remote}`);

  console.log("2️⃣ Preparing dev branch...");
  run("git checkout dev");
  run(`git pull ${PRIMARY.remote} dev`);

  console.log(`3️⃣ Creating & merging release PR on ${PRIMARY.repo}...`);
  try {
    const prUrl = ghAs(
      PRIMARY.user,
      `pr create -R ${PRIMARY.repo} --base main --head dev --title "Release ${targetVersion}" --body "Release ${targetVersion}"`
    );
    console.log(`   PR created: ${prUrl}`);
  } catch (err) {
    if (
      err.message.includes("No commits between") ||
      err.message.includes("already exists")
    ) {
      console.log(
        "   dev is already even with main or PR already open, proceeding..."
      );
    } else {
      throw err;
    }
  }

  try {
    ghAs(PRIMARY.user, `pr merge dev -R ${PRIMARY.repo} --merge`);
    console.log("   PR merged successfully into main.");
  } catch (err) {
    console.log(`   Merge step note: ${err.message.split("\n")[0]}`);
  }

  console.log("4️⃣ Updating local main branch...");
  run("git checkout main");
  run(`git pull ${PRIMARY.remote} main`);

  console.log(
    `5️⃣ Adding Vercel deployment author commit for ${deploy.user}...`
  );
  run(
    `git commit --allow-empty -m "Release ${targetVersion}"`,
    authorEnvForDeploy(deploy)
  );

  console.log(`6️⃣ Tagging ${targetVersion}...`);
  run(`git tag ${targetVersion}`);

  console.log("7️⃣ Pushing main and tags to primary + deploy...");
  run(`git push ${PRIMARY.remote} main`);
  run(`git push ${deploy.remote} main`);
  run(`git push ${PRIMARY.remote} ${targetVersion}`);
  run(`git push ${deploy.remote} ${targetVersion}`);

  console.log(`8️⃣ Creating GitHub release on ${PRIMARY.repo}...`);
  try {
    ghAs(
      PRIMARY.user,
      `release create ${targetVersion} -R ${PRIMARY.repo} --title "Release ${targetVersion}" --generate-notes`
    );
    console.log(
      `   Created: https://github.com/${PRIMARY.repo}/releases/tag/${targetVersion}`
    );
  } catch (err) {
    console.log(`   Note: ${err.message.split("\n")[0]}`);
  }

  console.log(`9️⃣ Creating GitHub release on ${deploy.repo}...`);
  try {
    ghAs(
      deploy.user,
      `release create ${targetVersion} -R ${deploy.repo} --title "Release ${targetVersion}" --generate-notes`
    );
    console.log(
      `   Created: https://github.com/${deploy.repo}/releases/tag/${targetVersion}`
    );
  } catch (err) {
    console.log(`   Note: ${err.message.split("\n")[0]}`);
  }

  ensureGhUser(PRIMARY.user);

  console.log("🔟 Syncing dev back with main...");
  run("git checkout dev");
  run(`git pull ${PRIMARY.remote} dev`);
  run("git merge main -m 'Merge main into dev after release'");
  run(`git push ${PRIMARY.remote} dev`);
  run(`git push ${deploy.remote} dev`);

  verifySyncStatus();
  console.log(`\n🎉 Release ${targetVersion} completed successfully!`);
}

function mergeFeature(branchName) {
  if (!branchName) {
    throw new Error(
      "Usage: node scripts/pipeline.mjs merge-feature <branch-name>"
    );
  }

  checkCleanTree();
  const deploy = ensureRemotes();
  console.log(`\n🔀 Merging feature branch "${branchName}" into dev...`);

  console.log("1️⃣ Pushing branch to primary + deploy...");
  run(`git push ${PRIMARY.remote} ${branchName}`);
  run(`git push ${deploy.remote} ${branchName}`);

  console.log(`2️⃣ Creating PR against dev on ${PRIMARY.repo}...`);
  const commitMsg = run(`git log -1 --pretty=%B ${branchName}`)
    .trim()
    .split("\n")[0];
  const prTitle = commitMsg || `Merge ${branchName} into dev`;

  try {
    const prUrl = ghAs(
      PRIMARY.user,
      `pr create -R ${PRIMARY.repo} --base dev --head ${branchName} --title "${prTitle}" --body "${prTitle}"`
    );
    console.log(`   PR created: ${prUrl}`);
  } catch (err) {
    console.log(`   Note: ${err.message.split("\n")[0]}`);
  }

  console.log("3️⃣ Merging PR into dev...");
  ghAs(PRIMARY.user, `pr merge ${branchName} -R ${PRIMARY.repo} --merge`);

  console.log("4️⃣ Syncing local dev and remotes...");
  run("git checkout dev");
  run(`git pull ${PRIMARY.remote} dev`);
  run(`git push ${deploy.remote} dev`);

  verifySyncStatus();
  console.log(
    `\n✅ Feature branch "${branchName}" merged into dev successfully.`
  );
}

function hotfix(branchName) {
  if (!branchName) {
    throw new Error("Usage: node scripts/pipeline.mjs hotfix <branch-name>");
  }

  checkCleanTree();
  const deploy = ensureRemotes();
  console.log(`\n🔥 Processing hotfix "${branchName}"...`);

  const currentVersion = getLatestSemver();
  const nextVersion = bumpVersion(currentVersion, "patch");

  console.log("1️⃣ Pushing hotfix branch to primary + deploy...");
  run(`git push ${PRIMARY.remote} ${branchName}`);
  run(`git push ${deploy.remote} ${branchName}`);

  const commitMsg = run(`git log -1 --pretty=%B ${branchName}`)
    .trim()
    .split("\n")[0];
  const hotfixTitle = commitMsg.startsWith("Hotfix")
    ? commitMsg
    : `Hotfix ${commitMsg}`;

  console.log("2️⃣ Opening and merging hotfix PR against main...");
  ghAs(
    PRIMARY.user,
    `pr create -R ${PRIMARY.repo} --base main --head ${branchName} --title "Release ${nextVersion}" --body "${hotfixTitle}"`
  );
  ghAs(PRIMARY.user, `pr merge ${branchName} -R ${PRIMARY.repo} --merge`);

  console.log("3️⃣ Opening and merging hotfix PR against dev...");
  ghAs(
    PRIMARY.user,
    `pr create -R ${PRIMARY.repo} --base dev --head ${branchName} --title "${hotfixTitle}" --body "${hotfixTitle}"`
  );
  ghAs(PRIMARY.user, `pr merge ${branchName} -R ${PRIMARY.repo} --merge`);

  console.log("4️⃣ Tagging release and pushing to primary + deploy...");
  run("git checkout main");
  run(`git pull ${PRIMARY.remote} main`);

  run(
    `git commit --allow-empty -m "Hotfix release ${nextVersion}"`,
    authorEnvForDeploy(deploy)
  );

  run(`git tag ${nextVersion}`);
  run(`git push ${PRIMARY.remote} main`);
  run(`git push ${deploy.remote} main`);
  run(`git push ${PRIMARY.remote} ${nextVersion}`);
  run(`git push ${deploy.remote} ${nextVersion}`);

  console.log("5️⃣ Creating GitHub releases on both repositories...");
  ghAs(
    PRIMARY.user,
    `release create ${nextVersion} -R ${PRIMARY.repo} --title "Release ${nextVersion}" --generate-notes`
  );
  ghAs(
    deploy.user,
    `release create ${nextVersion} -R ${deploy.repo} --title "Release ${nextVersion}" --generate-notes`
  );
  ensureGhUser(PRIMARY.user);

  console.log("6️⃣ Updating local dev...");
  run("git checkout dev");
  run(`git pull ${PRIMARY.remote} dev`);
  run(`git push ${deploy.remote} dev`);

  verifySyncStatus();
  console.log(`\n🎉 Hotfix release ${nextVersion} completed!`);
}

function setDeploy(profileKey) {
  if (!profileKey) {
    const active = resolveActiveDeployKey();
    const deploy = getActiveDeployProfile();
    console.log(`Active deploy profile: ${active}`);
    console.log(`  remote: ${deploy.remote}`);
    console.log(`  repo:   ${deploy.repo}`);
    console.log(`  user:   ${deploy.user}`);
    console.log(`  author: ${deploy.authorName} <${deploy.authorEmail}>`);
    console.log(`\nAvailable: ${listDeployProfiles().join(", ")}`);
    console.log("Switch with: npm run pipeline -- set-deploy <profile>");
    return;
  }

  const deploy = setActiveDeployProfile(profileKey);
  ensureRemotes();
  console.log(`\n✅ Active deploy profile set to "${deploy.key}"`);
  console.log(`   ${deploy.remote} → ${deploy.sshUrl}`);
  console.log(`   Release author → ${deploy.authorName} <${deploy.authorEmail}>`);
}

function main() {
  const args = process.argv.slice(2);
  const command = args[0] || "help";

  try {
    switch (command) {
      case "sync":
        syncAll();
        break;
      case "status":
        verifySyncStatus();
        break;
      case "set-deploy":
        setDeploy(args[1]);
        break;
      case "release": {
        const typeFlag = args.find(
          (a) => a === "--minor" || a === "--major" || a === "--patch"
        );
        const bumpType = typeFlag ? typeFlag.slice(2) : "patch";
        const explicitVer = args.find((a) => /^v?\d+\.\d+\.\d+$/.test(a));
        release(explicitVer, bumpType);
        break;
      }
      case "merge-feature":
        mergeFeature(args[1]);
        break;
      case "hotfix":
        hotfix(args[1]);
        break;
      default:
        console.log(`
Securo Multi-Repo Pipeline CLI

Primary is always ${PRIMARY.repo}.
Deploy remote follows the active profile (Vercel failover target).

Usage:
  node scripts/pipeline.mjs status               Verify sync (primary + active deploy)
  node scripts/pipeline.mjs sync                 Push all branches/tags to primary + deploy
  node scripts/pipeline.mjs set-deploy           Show active deploy profile
  node scripts/pipeline.mjs set-deploy <name>    Toggle deploy profile (${listDeployProfiles().join(" | ")})
  node scripts/pipeline.mjs merge-feature <br>   Merge feature branch into dev
  node scripts/pipeline.mjs release              Send patch release
  node scripts/pipeline.mjs release --minor      Send minor release
  node scripts/pipeline.mjs release --major      Send major release
  node scripts/pipeline.mjs release v1.4.27      Send specific semver release
  node scripts/pipeline.mjs hotfix <br>          Hotfix pipeline (main + dev + release)

Env override: SECURO_DEPLOY_PROFILE=${listDeployProfiles().join("|")}
`);
        break;
    }
  } catch (err) {
    console.error(`\n❌ Error: ${err.message}`);
    process.exit(1);
  }
}

main();
