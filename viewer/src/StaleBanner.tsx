import { useEffect, useState } from 'react';
import type { ViewerCatalog } from './catalog';

export function StaleBanner({ build }: { build: ViewerCatalog['build'] }) {
  const [banner, setBanner] = useState<{ state: 'stale' | 'unknown'; message: string } | null>(null);

  useEffect(() => {
    let active = true;
    const shortCommit = build.commit.slice(0, 7);

    function unknown(reason: string) {
      if (active) setBanner({
        state: 'unknown',
        message: `Freshness unknown: built from ${shortCommit}; ${reason}. Check the repository's latest Workers build.`,
      });
    }

    async function checkFreshness() {
      try {
        const repositoryPath = new URL(build.repository).pathname.replace(/\/$/u, '');
        const response = await fetch(`https://api.github.com/repos${repositoryPath}/commits/main`, {
          headers: { Accept: 'application/vnd.github.sha' },
        });
        if (!response.ok) {
          unknown(`GitHub answered with status ${response.status}`);
          return;
        }
        const mainCommit = (await response.text()).trim();
        if (active) setBanner(mainCommit === build.commit ? null : {
          state: 'stale',
          message: `Stale: built from ${shortCommit}; main is at ${mainCommit.slice(0, 7)}.`,
        });
      } catch {
        unknown('GitHub did not answer');
      }
    }

    void checkFreshness();
    return () => { active = false; };
  }, [build.commit, build.repository]);

  return banner ? <div className="stale-banner" role="status" data-stale-banner={banner.state}>{banner.message}</div> : null;
}
