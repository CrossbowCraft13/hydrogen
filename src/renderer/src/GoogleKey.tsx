import { useState } from 'react';
import { h, useAction } from './bridge';
import { Button, Problem } from './ui';

/** Google only lets an app publish through a key that belongs to someone. This is a one-time setup of the owner's own. */
export function GoogleKey() {
  const a = useAction();
  const [over, setOver] = useState(false);
  const take = (f?: File | null) => { if (f) void a.run(async () => h.googleClient(await f.text())); };
  return (
    <div className="google-key">
      <p>YouTube needs a free Google key that belongs to you. You make it once, in about five minutes.</p>
      <ol>
        <li><button type="button" className="link" onClick={() => h.link('google-apis')}>Turn on the YouTube services</button>. Create a project when Google asks.</li>
        <li><button type="button" className="link" onClick={() => h.link('google-audience')}>Set up the sign-in page</button>. Choose External, then press Publish app. Without that, Google signs you out every week.</li>
        <li><button type="button" className="link" onClick={() => h.link('google-client')}>Create the key</button>. Choose Desktop app, then Download JSON.</li>
      </ol>
      <label className={`drop ${over ? 'over' : ''}`} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); take(e.dataTransfer.files[0]); }}>
        <input type="file" accept=".json,application/json" onChange={(e) => take(e.target.files?.[0])} />
        Drop the downloaded file here, or click to choose it
      </label>
      <Problem text={a.error} />
    </div>
  );
}

export function ConnectYouTube({ onDone, label = 'Continue with Google' }: { onDone?: () => void; label?: string }) {
  const a = useAction();
  return (
    <div className="stack">
      <Button kind="main" busy={a.busy} onClick={async () => { if (await a.run(h.youtubeConnect)) onDone?.(); }}>{a.busy ? 'Waiting for your browser' : label}</Button>
      {a.busy && <><p className="hint">Google may say it has not verified this app. That is because the key is your own. Choose Advanced, then continue, and tick every box.</p><button type="button" className="link" onClick={() => h.youtubeCancel()}>Cancel</button></>}
      <Problem text={a.error} />
    </div>
  );
}
