import {createBackports, deleteBackportBranch, setBackportConflictFreeLabels} from './backport.ts';

test('createBackports() with a PR checks only its labeled versions without searching candidates', async () => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', (url: string, {method}: {method?: string}) => {
    const {pathname, searchParams} = new URL(url);
    requests.push(`${method ?? 'GET'} ${pathname} ${searchParams.get('q') ?? ''}`.trim());
    if (pathname.endsWith('/milestones')) return Promise.resolve(Response.json([{title: '28.x', number: 1}, {title: '29.0.0', number: 2}]));
    return Promise.resolve(Response.json({total_count: 1, items: []}));
  });
  await createBackports({number: 1, labels: [{name: 'backport/v28'}]});
  await createBackports({number: 2, labels: [{name: 'backport/v28'}, {name: 'backport/done'}]});
  expect(requests).toEqual([
    'GET /repos/go-gitea/gitea/milestones',
    'HEAD /repos/go-gitea/gitea/branches/release/v28',
    'GET /search/issues is:pr repo:go-gitea/gitea base:release/v28 1 in:title',
    'GET /repos/go-gitea/gitea/milestones',
  ]);
});

test('setBackportConflictFreeLabels() skips PRs without a backport/v* label and removes their stale label', async () => {
  const requests: string[] = [];
  vi.stubGlobal('fetch', (url: string, {method}: {method?: string}) => {
    requests.push(`${method} ${new URL(url).pathname}`);
    return Promise.resolve(Response.json({}));
  });
  await setBackportConflictFreeLabels([{number: 1, labels: [{name: 'backport/conflict-free'}]}, {number: 2, labels: []}]);
  expect(requests).toEqual(['DELETE /repos/go-gitea/gitea/issues/1/labels/backport/conflict-free']);
});

test('deleteBackportBranch() deletes backport branches only in the token user\'s fork', async () => {
  const deleted: string[] = [];
  vi.stubGlobal('fetch', (url: string, {method}: {method?: string}) => {
    if (method === 'DELETE') deleted.push(new URL(url).pathname);
    return Promise.resolve(Response.json({login: 'GiteaBot'}));
  });
  for (const [ref, owner] of [['backport-123-v28', 'GiteaBot'], ['backport-123-v28', 'someone'], ['fix-123', 'GiteaBot']]) {
    await deleteBackportBranch({head: {ref, repo: {full_name: `${owner}/gitea`, owner: {login: owner}}}});
  }
  expect(deleted).toEqual(['/repos/GiteaBot/gitea/git/refs/heads/backport-123-v28']);
});
