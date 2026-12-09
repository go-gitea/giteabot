import {cherryPickPr, cloneTargetRepo, getPrBranchName, initializeGitRepo, isBackportConflictFree, isPrBranchName} from './git.ts';
import {fetchGiteaVersions, type GiteaVersion} from './giteaVersion.ts';
import {
  addComment,
  addLabels,
  backportPrExists,
  backportSkipLabels,
  branchExists,
  createBackportPr,
  deleteBranch,
  fetchCandidates,
  fetchCurrentUser,
  fetchGiteaFork,
  fetchPr,
  fetchTargeting,
  removeLabel,
} from './github.ts';

const backportConflictFreeLabel = 'backport/conflict-free';

// without PRs, checks all open ones targeting main
export async function setBackportConflictFreeLabels(prs?: {number: number; labels: {name: string}[]}[]) {
  prs ??= await fetchTargeting('main');
  const candidates = prs.filter((pr) => pr.labels.some((label) => label.name.startsWith('backport/v')));
  const repo = candidates.length ? await cloneTargetRepo(candidates.map((pr) => pr.number)) : undefined;
  for (const pr of prs) {
    try {
      const conflictFree = candidates.includes(pr) && (await isBackportConflictFree(repo!, `refs/pull/${pr.number}/head`));
      const labeled = pr.labels.some((label) => label.name === backportConflictFreeLabel);
      if (conflictFree && !labeled) await addLabels(pr.number, [backportConflictFreeLabel]);
      if (!conflictFree && labeled) await removeLabel(pr.number, backportConflictFreeLabel);
    } catch (error) {
      console.error(`backport_conflict_free check failed for #${pr.number}:`, error);
    }
  }
}

// GitHub only auto-deletes a fork branch when the merger can write to the fork
export async function deleteBackportBranch(pr: {head: {ref: string; repo: {full_name: string; owner: {login: string}} | null}}) {
  if (!isPrBranchName(pr.head.ref) || pr.head.repo?.owner.login !== (await fetchCurrentUser()).login) return;
  if (await deleteBranch(pr.head.repo.full_name, pr.head.ref)) {
    console.info(`Deleted branch ${pr.head.ref} of merged backport`);
  }
}

function needsBackport(pr: {labels: {name: string}[]}, majorMinorVersion: string) {
  const labels = new Set(pr.labels.map((label) => label.name));
  return labels.has(`backport/v${majorMinorVersion}`) && backportSkipLabels.every((label) => !labels.has(label));
}

let gitRepoCloned = false; // cloned on first use, most runs have nothing to cherry-pick

// a merged PR skips the search, which lags behind fresh labels
export async function createBackports(pr?: {number: number; labels: {name: string}[]}) {
  const versions = (await fetchGiteaVersions()).filter((version) => !pr || needsBackport(pr, version.majorMinorVersion));
  // skip the in-development next-minor milestone (no release branch yet)
  const hasBranch = await Promise.all(versions.map((v) => branchExists(`release/v${v.majorMinorVersion}`)));
  for (const [index, giteaVersion] of versions.entries()) {
    if (!hasBranch[index]) continue;
    const candidates = pr ? [pr] : (await fetchCandidates(giteaVersion.majorMinorVersion)).items;
    for (const candidate of candidates) {
      console.info(`Parsing #${candidate.number}`);
      await parseCandidate(candidate, giteaVersion);
    }
  }
}

async function parseCandidate(candidate: {number: number}, giteaVersion: GiteaVersion) {
  if (await backportPrExists(candidate, giteaVersion.majorMinorVersion)) {
    console.info(`Backport PR already exists for #${candidate.number}`);
    return;
  }
  const originalPr = await fetchPr(candidate.number);
  if (!gitRepoCloned) {
    const user = await fetchCurrentUser();
    await initializeGitRepo(await fetchGiteaFork(), user.login, user.email);
    gitRepoCloned = true;
  }
  console.info(`Cherry-picking #${originalPr.number}`);
  const success = await cherryPickPr(originalPr.merge_commit_sha!, originalPr.number, giteaVersion.majorMinorVersion);

  if (!success) {
    const branch = getPrBranchName(originalPr.number, giteaVersion.majorMinorVersion);
    await addComment(
      originalPr.number,
      `I was unable to create a backport for ${giteaVersion.majorMinorVersion}. @${originalPr.user.login}, please send one manually. :tea:

\`\`\`sh
git fetch origin release/v${giteaVersion.majorMinorVersion}
git switch -c ${branch} FETCH_HEAD
git cherry-pick ${originalPr.merge_commit_sha}
# fix conflicts, then git cherry-pick --continue
\`\`\`
`,
    );
    await addLabels(originalPr.number, ['backport/manual']);
    return;
  }

  console.info(`Creating backport PR for #${originalPr.number}`);
  await createBackportPr(originalPr, giteaVersion);
}
