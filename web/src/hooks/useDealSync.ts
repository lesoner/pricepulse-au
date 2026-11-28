import { useCallback, useEffect, useRef, useState } from 'react';
import type { DealsFeed } from '../../../shared/types';

export const GITHUB_OWNER = 'lesoner';
export const GITHUB_REPO = 'pricepulse-au';
export const COLLECT_WORKFLOW_FILE = 'collect.yml';
export const DEPLOY_WORKFLOW_FILE = 'deploy.yml';
export const ACTIONS_WORKFLOW_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/actions/workflows/${COLLECT_WORKFLOW_FILE}`;
export const GITHUB_PAT_CREATE_URL =
  'https://github.com/settings/personal-access-tokens/new';

const PAT_STORAGE_KEY = 'pricepulse-gh-pat';
const GITHUB_API_BASE = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}`;

export type SyncPhase =
  | 'idle'
  | 'triggering'
  | 'collecting'
  | 'deploying'
  | 'reloading'
  | 'done'
  | 'error';

export interface DealSyncState {
  phase: SyncPhase;
  message: string | null;
  runUrl: string | null;
  hasToken: boolean;
  isRunning: boolean;
  saveToken: (token: string) => void;
  clearToken: () => void;
  triggerScrape: () => Promise<void>;
  cancel: () => void;
}

interface WorkflowRun {
  id: number;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
}

interface WorkflowRunsResponse {
  workflow_runs?: WorkflowRun[];
}

function readStoredToken(): string | null {
  try {
    const raw = window.localStorage.getItem(PAT_STORAGE_KEY)?.trim();
    return raw ? raw : null;
  } catch {
    return null;
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function formatGitHubError(status: number): string {
  if (status === 401) {
    return 'GitHub token is invalid or expired.';
  }
  if (status === 403) {
    return 'Token lacks Actions: Read and write permission for this repo.';
  }
  if (status === 404) {
    return `Cannot access ${GITHUB_OWNER}/${GITHUB_REPO} workflows with this token.`;
  }
  return `GitHub API returned HTTP ${status}.`;
}

async function findRecentRun(
  workflowFile: string,
  token: string,
  sinceMs: number,
  signal: AbortSignal,
  eventFilter?: string
): Promise<WorkflowRun | null> {
  const query = eventFilter
    ? `?event=${encodeURIComponent(eventFilter)}&per_page=5`
    : '?per_page=5';
  const url = `${GITHUB_API_BASE}/actions/workflows/${workflowFile}/runs${query}`;

  // GitHub Actions API can take several seconds to list a newly dispatched run.
  for (let attempt = 0; attempt < 9; attempt += 1) {
    if (attempt > 0) {
      await sleep(4_000, signal);
    }
    const res = await fetch(url, {
      cache: 'no-store',
      headers: githubHeaders(token),
      signal,
    });
    if (!res.ok) {
      throw new Error(formatGitHubError(res.status));
    }
    const payload = (await res.json()) as WorkflowRunsResponse;
    const match = (payload.workflow_runs ?? []).find(
      (run) => Date.parse(run.created_at) >= sinceMs - 15_000
    );
    if (match) {
      return match;
    }
  }
  return null;
}

async function waitForRunCompletion(
  runId: number,
  token: string,
  signal: AbortSignal,
  onStatus: (status: string) => void
): Promise<WorkflowRun> {
  const url = `${GITHUB_API_BASE}/actions/runs/${runId}`;
  const maxAttempts = 100; // ~10 minutes at 6s intervals

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    if (attempt > 0) {
      await sleep(6_000, signal);
    }
    const res = await fetch(url, {
      cache: 'no-store',
      headers: githubHeaders(token),
      signal,
    });
    if (!res.ok) {
      throw new Error(formatGitHubError(res.status));
    }
    const run = (await res.json()) as WorkflowRun;
    onStatus(run.status);
    if (run.status === 'completed') {
      return run;
    }
  }

  throw new Error('Timed out waiting for GitHub Actions workflow to finish.');
}

/** Dispatches and monitors an on-demand GitHub Actions scrape + Pages deploy. */
export function useDealSync(params: {
  currentGeneratedAt: string | null;
  onReloadFeed: () => Promise<DealsFeed | null>;
}): DealSyncState {
  const { currentGeneratedAt, onReloadFeed } = params;
  const [token, setToken] = useState<string | null>(() => readStoredToken());
  const [phase, setPhase] = useState<SyncPhase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [runUrl, setRunUrl] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const generatedAtRef = useRef<string | null>(currentGeneratedAt);
  generatedAtRef.current = currentGeneratedAt;

  const isRunning =
    phase === 'triggering' ||
    phase === 'collecting' ||
    phase === 'deploying' ||
    phase === 'reloading';

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const saveToken = useCallback((raw: string) => {
    const cleaned = raw.trim();
    if (!cleaned) return;
    try {
      window.localStorage.setItem(PAT_STORAGE_KEY, cleaned);
    } catch {
      // Ignore storage access errors in restricted environments.
    }
    setToken(cleaned);
    setPhase('idle');
    setMessage(null);
    setRunUrl(null);
  }, []);

  const clearToken = useCallback(() => {
    abortRef.current?.abort();
    try {
      window.localStorage.removeItem(PAT_STORAGE_KEY);
    } catch {
      // Ignore storage access errors.
    }
    setToken(null);
    setPhase('idle');
    setMessage(null);
    setRunUrl(null);
  }, []);

  const cancel = useCallback(() => {
    abortRef.current?.abort();
    setPhase('idle');
    setMessage(null);
  }, []);

  const triggerScrape = useCallback(async () => {
    if (!token || isRunning) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;

    const startedAtMs = Date.now();
    const previousGeneratedAt = generatedAtRef.current;

    setPhase('triggering');
    setMessage('Requesting fresh scrape on GitHub Actions...');
    setRunUrl(ACTIONS_WORKFLOW_URL);

    try {
      const dispatchRes = await fetch(
        `${GITHUB_API_BASE}/actions/workflows/${COLLECT_WORKFLOW_FILE}/dispatches`,
        {
          method: 'POST',
          headers: {
            ...githubHeaders(token),
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ ref: 'main' }),
          signal,
        }
      );

      if (!dispatchRes.ok) {
        throw new Error(formatGitHubError(dispatchRes.status));
      }

      setPhase('collecting');
      setMessage('Scrape queued on GitHub Actions...');

      const collectRun = await findRecentRun(
        COLLECT_WORKFLOW_FILE,
        token,
        startedAtMs,
        signal,
        'workflow_dispatch'
      );

      if (!collectRun) {
        throw new Error(
          'Workflow was dispatched, but the run did not appear yet. Check GitHub Actions.'
        );
      }

      setRunUrl(collectRun.html_url);

      const completedCollect = await waitForRunCompletion(
        collectRun.id,
        token,
        signal,
        (status) => {
          if (status === 'in_progress') {
            setMessage('Collecting deals from AU retailers (~100s)...');
          } else if (status === 'queued') {
            setMessage('Scrape queued on GitHub Actions...');
          }
        }
      );

      if (completedCollect.conclusion !== 'success') {
        throw new Error(
          `Collection workflow finished with status: ${completedCollect.conclusion ?? 'unknown'}.`
        );
      }

      const deploySearchSinceMs = Date.now();
      setPhase('deploying');
      setMessage('Building and deploying updated feed (~45s)...');

      const deployRun = await findRecentRun(
        DEPLOY_WORKFLOW_FILE,
        token,
        deploySearchSinceMs,
        signal
      );

      if (deployRun) {
        setRunUrl(deployRun.html_url);
        const completedDeploy = await waitForRunCompletion(
          deployRun.id,
          token,
          signal,
          (status) => {
            if (status === 'in_progress') {
              setMessage('Deploying updated deals to GitHub Pages...');
            }
          }
        );

        if (completedDeploy.conclusion !== 'success') {
          throw new Error(
            `Deploy workflow finished with status: ${completedDeploy.conclusion ?? 'unknown'}.`
          );
        }
      }

      setPhase('reloading');
      setMessage('Pulling updated deals into app...');

      // Allow brief GitHub Pages CDN propagation after deploy completes.
      for (let attempt = 0; attempt < 6; attempt += 1) {
        if (attempt > 0) {
          await sleep(5_000, signal);
        }
        const nextFeed = await onReloadFeed();
        if (
          nextFeed &&
          (!previousGeneratedAt || nextFeed.generatedAt !== previousGeneratedAt)
        ) {
          break;
        }
      }

      setPhase('done');
      setMessage('Deals updated.');
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setPhase('error');
      setMessage(
        err instanceof Error ? err.message : 'Unable to trigger deal refresh.'
      );
    }
  }, [isRunning, onReloadFeed, token]);

  return {
    phase,
    message,
    runUrl,
    hasToken: token !== null,
    isRunning,
    saveToken,
    clearToken,
    triggerScrape,
    cancel,
  };
}
