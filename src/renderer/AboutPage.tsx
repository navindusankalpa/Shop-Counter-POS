import { useEffect, useState } from 'react';
import type { AppStatus } from '../shared/ipc';
import {
  APP_NAME,
  COPYRIGHT_LINE,
  MIT_LICENCE_TEXT,
  REPOSITORY_URL,
  COPYRIGHT_HOLDER,
} from '../shared/licence';

export function AboutPage(): React.JSX.Element {
  const [version, setVersion] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    window.pos
      .getAppStatus()
      .then((result) => {
        if (active && result.ok) {
          setVersion((result.data as AppStatus).appVersion);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>About {APP_NAME}</h1>
          <p>Free point of sale software for shops, released under the MIT licence.</p>
          <p>Developed by {COPYRIGHT_HOLDER}</p>
        </div>
      </div>

      <section className="card" aria-labelledby="about-free">
        <h2 className="section-title" id="about-free">Free to use</h2>
        <p className="card-lead">
          {APP_NAME} is free of charge. Use it in your shop, copy it, change it, and share it,
          including in a business, provided the copyright notice and licence text remain with it.
        </p>
        <p className="card-lead">
          The software is provided as it is, without warranty of any kind. Check the results it gives, and keep your
          own records, until you are satisfied with it for your shop.
        </p>
      </section>

      <section className="card" aria-labelledby="about-version">
        <h2 className="section-title" id="about-version">Version and copyright</h2>
        <dl className="about-list">
          <dt>Version</dt>
          <dd>{version ?? 'Loading'}</dd>
          <dt>Copyright</dt>
          <dd>{COPYRIGHT_LINE}</dd>
          <dt>Licence</dt>
          <dd>MIT licence</dd>
          <dt>Source code</dt>
          <dd>{REPOSITORY_URL}</dd>
        </dl>
      </section>

      <section className="card" aria-labelledby="about-licence">
        <h2 className="section-title" id="about-licence">Licence</h2>
        <details>
          <summary>Show the full licence text</summary>
          <pre className="licence-text">{MIT_LICENCE_TEXT}</pre>
        </details>
      </section>
    </div>
  );
}
