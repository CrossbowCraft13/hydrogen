import { useState } from 'react';
import type { CommentKind, CommentRules, HiddenComment, Settings, Snapshot } from '../../shared/types';
import { h, useAction } from './bridge';
import { ago, count } from './format';
import { Button, Choices, Icon, Problem, Row, Sheet, Switch } from './ui';

const RULES: { value: CommentRules; label: string }[] = [{ value: 'spam', label: 'Spam only' }, { value: 'abuse', label: 'Spam and abuse' }, { value: 'strict', label: 'Insults too' }];
const COVERS: Record<CommentRules, string> = {
  spam: 'Advertising, scams and people who pretend to be you.',
  abuse: 'Advertising, scams, hate, threats and harassment.',
  strict: 'Advertising, scams, hate, threats, harassment and plain insults.',
};
const KINDS: Record<CommentKind, string> = { scam: 'Scam', spam: 'Spam', abuse: 'Abuse', rude: 'Insult' };

/** The settings of comment moderation. */
export function CommentRows({ s }: { s: Settings }) {
  return (
    <div className="rows">
      <Row title="Moderate comments" note={s.madeForKids ? 'Channels for children have no comments.' : 'Hydrogen reads new comments every half hour and hides the bad ones. You can bring each one back.'}>
        <Switch label="Moderate comments" on={s.moderateComments} onChange={(moderateComments) => h.settings({ moderateComments })} />
      </Row>
      {s.moderateComments && <Row title="Hide" note={`${COVERS[s.commentRules]} Criticism always stays.`}><Choices label="Hide" value={s.commentRules} options={RULES} onChange={(commentRules) => h.settings({ commentRules })} /></Row>}
    </div>
  );
}

/** What Hydrogen did with the comments, in one line on the dashboard. */
export function CommentsPanel({ s }: { s: Snapshot }) {
  const [open, setOpen] = useState(false);
  const a = useAction();
  const { comments: c, settings } = s;
  const on = settings.moderateComments && !settings.madeForKids;
  const hidden = c.hidden.filter((x) => x.state === 'hidden').length;
  if (!on && !c.hidden.length) return null;
  const line = !on ? 'Moderation is off.' : settings.paused ? 'Nothing is checked until you resume.' : c.busy ? 'Reading the new comments' : c.problem ?? (c.checkedAt ? `Checked ${ago(c.checkedAt)}. ${count(c.read)} read so far.` : 'The first check starts in a minute.');
  return (
    <section className="panel comments" aria-label="Comments">
      <div><h2>Comments</h2><p className="hint" role="status">{line}</p><Problem text={a.error === c.problem ? '' : a.error} /></div>
      <div className="comments-tools">
        {on && !settings.paused && <button type="button" className="icon-button" aria-label="Check the comments now" title="Check now" disabled={c.busy} onClick={() => a.run(h.commentsCheck)}><Icon name="refresh" /></button>}
        <Button onClick={() => setOpen(true)}>{hidden ? `${count(hidden)} hidden` : 'Nothing hidden'}</Button>
      </div>
      {open && <HiddenComments s={s} onClose={() => setOpen(false)} />}
    </section>
  );
}

function HiddenComments({ s, onClose }: { s: Snapshot; onClose: () => void }) {
  const list = s.comments.hidden;
  return (
    <Sheet title="Hidden comments" onClose={onClose}>
      <p className="hint">Viewers no longer see these. YouTube keeps them for up to 60 days.</p>
      {list.length ? <ul className="hidden-comments">{list.map((c) => <Hidden key={c.id} c={c} />)}</ul> : <p className="comments-empty">Nothing had to be hidden so far.</p>}
      <CommentRows s={s.settings} />
    </Sheet>
  );
}

function Hidden({ c }: { c: HiddenComment }) {
  const a = useAction();
  const [sure, setSure] = useState(false);
  return (
    <li data-state={c.state}>
      <div className="comment-head"><b>{c.author}</b><span>{KINDS[c.kind]}, {ago(c.at)}</span></div>
      <p>{c.text}</p>
      <div className="comment-tools">
        {c.state === 'public' ? <span className="hint">Visible on YouTube again. Hydrogen leaves it alone.</span> : <>
          {c.state === 'failed' ? <span className="hint">YouTube did not hide this one.</span> : <Button busy={a.busy} onClick={() => a.run(() => h.commentShow(c.id))}>Show again</Button>}
          {sure ? <Button kind="danger" busy={a.busy} onClick={() => a.run(() => h.commentRemove(c.id))}>Remove for good</Button> : <Button kind="quiet" onClick={() => setSure(true)}>Remove</Button>}
        </>}
        <button type="button" className="link" onClick={() => h.openUrl(`https://www.youtube.com/watch?v=${c.videoId}&lc=${c.id}`)}>Open the video</button>
      </div>
      <Problem text={a.error} />
    </li>
  );
}
