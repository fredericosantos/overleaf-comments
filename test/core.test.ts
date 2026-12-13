import test from 'node:test';
import assert from 'node:assert/strict';
import { locate, occurrenceAt, highlightShape, lfView, shiftAnchor, anchorAt, reanchor, type TextChange } from '../src/anchor.ts';
import { pathIn, projectIdFromRemote } from '../src/project.ts';
import { posix, win32 } from 'node:path';
import { authorOf, clipForThread, visibleIndices, messageHeight, THREAD_MAX_LINES, COLLAPSE_LINES, COLLAPSE_CHARS } from '../src/text.ts';

const id = '6acf64d6fe2f2fd26f343c60';

test('projectIdFromRemote', () => {
  assert.equal(projectIdFromRemote(`https://git.overleaf.com/${id}`), id);
  assert.equal(projectIdFromRemote(`https://git@git.overleaf.com/${id}.git\n`), id);
  // exactly what `git remote -v` prints
  assert.equal(projectIdFromRemote(`origin\thttps://git.overleaf.com/${id} (fetch)`), id);
  assert.equal(projectIdFromRemote('https://github.com/a/b'), undefined);
});

test('pathIn: a file of the project gets its Overleaf path; files of sibling clones and the root itself do not', () => {
  assert.equal(pathIn('/ws/paper', '/ws/paper/chap/f1.tex', posix), 'chap/f1.tex');
  assert.equal(pathIn('/ws/paper', '/ws/paper-v2/main.tex', posix), undefined); // a sibling whose name starts the same
  assert.equal(pathIn('/ws/paper', '/ws/other/main.tex', posix), undefined);
  assert.equal(pathIn('/ws', '/ws/paper/main.tex', posix), 'paper/main.tex');
  assert.equal(pathIn('/ws/paper', '/ws/paper', posix), undefined);
  assert.equal(pathIn('/ws/paper', '/ws/paper/..notes.tex', posix), '..notes.tex');
  assert.equal(pathIn('C:\\ws\\paper', 'C:\\ws\\paper\\chap\\f1.tex', win32), 'chap/f1.tex');
  assert.equal(pathIn('C:\\ws\\paper', 'D:\\paper\\main.tex', win32), undefined);
});

test('locate: exact, shifted, lost', () => {
  const t = 'foo bar foo baz';
  assert.deepEqual(locate(t, 8, 'foo'), { start: 8, end: 11, found: true });
  // comment said position 7 (stale): nearest occurrence wins
  assert.deepEqual(locate(t, 7, 'foo'), { start: 8, end: 11, found: true });
  assert.deepEqual(locate(t, 2, 'foo'), { start: 0, end: 3, found: true });
  assert.deepEqual(locate(t, 100, 'zzz'), { start: 15, end: 15, found: false });
});

test('occurrenceAt matches olcli scan order', () => {
  const t = 'ab ab ab';
  assert.equal(occurrenceAt(t, 0, 'ab'), 1);
  assert.equal(occurrenceAt(t, 3, 'ab'), 2);
  assert.equal(occurrenceAt(t, 6, 'ab'), 3);
  assert.equal(occurrenceAt(t, 1, 'ab'), undefined); // not a match start
  assert.equal(occurrenceAt('aaa', 1, 'aa'), undefined); // overlapping: olcli would pick offset 0 or none
  assert.equal(occurrenceAt(t, 0, ''), undefined);
});

test('highlightShape: text within a line, whole lines across lines or on a blank line', () => {
  const p = (line: number, character: number) => ({ line, character });
  assert.deepEqual(highlightShape(p(2, 4), p(2, 9)), { kind: 'text', lastLine: 2 });
  assert.deepEqual(highlightShape(p(2, 0), p(4, 12)), { kind: 'lines', lastLine: 4 }); // three lines
  assert.deepEqual(highlightShape(p(7, 3), p(8, 5)), { kind: 'lines', lastLine: 8 }); // two lines, partial first/last
  assert.deepEqual(highlightShape(p(2, 0), p(4, 0)), { kind: 'lines', lastLine: 3 }); // ends at col 0 of next line = trailing newline
  assert.deepEqual(highlightShape(p(5, 0), p(6, 0)), { kind: 'lines', lastLine: 5 }); // blank line comment (its line break)
});

test('lfView maps offsets both ways on CRLF text and is free on LF text', () => {
  const plain = lfView('a\nb');
  assert.deepEqual([plain.lf, plain.fromDoc(2), plain.toDoc(2)], ['a\nb', 2, 2]);
  const v = lfView('a\r\nb\r\nc'); // doc: a0 \r1 \n2 b3 \r4 \n5 c6
  assert.equal(v.lf, 'a\nb\nc');
  assert.deepEqual([v.fromDoc(3), v.fromDoc(6)], [2, 4]);
  assert.deepEqual([v.toDoc(2), v.toDoc(4)], [3, 6]); // 'b' and 'c'
  assert.equal(v.lf[v.fromDoc(6)], 'c');
});

test('shiftAnchor: before moves it, after leaves it, boundaries stay outside, inside marks touched', () => {
  assert.deepEqual(shiftAnchor(10, 15, [{ offset: 0, length: 0, text: 'xx' }]), { start: 12, end: 17, touched: false });
  assert.deepEqual(shiftAnchor(10, 15, [{ offset: 20, length: 0, text: 'xx' }]), { start: 10, end: 15, touched: false });
  assert.deepEqual(shiftAnchor(10, 15, [{ offset: 10, length: 0, text: 'xx' }]), { start: 12, end: 17, touched: false }); // typed at the start
  assert.deepEqual(shiftAnchor(10, 15, [{ offset: 15, length: 0, text: 'xx' }]), { start: 10, end: 15, touched: false }); // typed at the end
  assert.deepEqual(shiftAnchor(10, 15, [{ offset: 11, length: 2, text: '' }]), { start: 10, end: 13, touched: true }); // deleted inside
  assert.equal(shiftAnchor(10, 15, [{ offset: 8, length: 4, text: 'z' }]).touched, true); // overlaps the start
  // two changes in one event (multi-cursor), both in pre-change coordinates
  assert.deepEqual(shiftAnchor(10, 15, [{ offset: 0, length: 0, text: 'a' }, { offset: 30, length: 0, text: 'b' }]), { start: 11, end: 16, touched: false });
});

test('anchorAt: selection, line fallback, blank line, CRLF, repeated text', () => {
  const t = 'one two\n\nthree two\n';
  assert.deepEqual(anchorAt(t, 4, 7), { selectedText: 'two', occurrence: 1 });
  assert.deepEqual(anchorAt(t, 15, 18), { selectedText: 'two', occurrence: 2 }); // the second "two"
  assert.deepEqual(anchorAt(t, 11, 11), { selectedText: 'three two', occurrence: 1 }); // nothing selected: the line
  assert.deepEqual(anchorAt(t, 8, 8), { selectedText: '\n', occurrence: 2 }); // blank line = its break (2nd "\n")
  assert.deepEqual(anchorAt('abc', 3, 3), { selectedText: 'abc', occurrence: 1 }); // end of a non-blank line: that line
  assert.equal(anchorAt('abc\n', 4, 4), undefined); // the empty last line has no break to anchor to
  const crlf = 'one two\r\n\r\nthree two\r\n';
  assert.deepEqual(anchorAt(crlf, 4, 7), { selectedText: 'two', occurrence: 1 });
  assert.deepEqual(anchorAt('x\r\ny\r\nz', 0, 4), { selectedText: 'x\ny', occurrence: 1 }); // multi-line selection sent with "\n"
});

import { Model, parseCache, serializeCache, INTENT_TTL_MS } from '../src/model.ts';
const cm = (id: string, resolved = false) => ({ threadId: id, docId: 'd', path: 'a.tex', position: 0, line: 1, column: 1, selectedText: 'x', resolved, messages: [] });

test('Model: a slow older fetch cannot overwrite a newer one', () => {
  const m = new Model();
  const slow = m.nextTicket();
  const fast = m.nextTicket();
  assert.equal(m.applyFetch(fast, [cm('a', true)]), true);
  assert.equal(m.applyFetch(slow, [cm('a', false)]), false); // stale: dropped
  assert.equal(m.view(0)[0].resolved, true);
});

test('Model: a resolve intent survives a lagging server, clears when the server agrees, expires after the TTL', () => {
  const m = new Model();
  m.applyFetch(m.nextTicket(), [cm('a')]);
  m.setIntent('a', true, 1000);
  assert.equal(m.view(1001)[0].resolved, true); // optimistic
  m.applyFetch(m.nextTicket(), [cm('a', false)]); // server lags: still open
  assert.equal(m.view(1002)[0].resolved, true); // still shown resolved
  assert.equal(m.view(1000 + INTENT_TTL_MS)[0].resolved, false); // gave up waiting: server wins
  m.setIntent('a', true, 5000);
  m.applyFetch(m.nextTicket(), [cm('a', true)]); // server caught up: intent dropped
  m.applyFetch(m.nextTicket(), [cm('a', false)]); // later reopened elsewhere
  assert.equal(m.view(5001)[0].resolved, false);
  m.setIntent('a', true, 6000);
  m.clearIntent('a', true); // write failed: rolled back
  assert.equal(m.view(6001)[0].resolved, false);
  m.setIntent('a', true, 7000);
  m.setIntent('a', false, 7001); // user changed their mind
  m.clearIntent('a', true); // the first write fails: must not erase the newer intent
  assert.equal(m.view(7002)[0].resolved, false);
  m.clearIntent('a', false);
});

test('Model.reset makes in-flight fetches stale', () => {
  const m = new Model();
  const t = m.nextTicket();
  m.reset();
  assert.equal(m.applyFetch(t, [cm('a')]), false);
  assert.deepEqual(m.view(0), []);
});

test('cache: only a well-formed cache for the same project is accepted', () => {
  const file = serializeCache('P1', [cm('a')], 123);
  assert.equal(parseCache(file, 'P1')?.comments.length, 1);
  assert.equal(parseCache(file, 'P2'), undefined); // another project
  assert.equal(parseCache(file, undefined)?.at, 123); // project unknown yet: accept for a first paint
  assert.equal(parseCache([cm('a')], 'P1'), undefined); // old unversioned format (a bare array)
  assert.equal(parseCache({ v: 1, projectId: 'P1', at: 1, comments: [{ nope: 1 }] }, 'P1'), undefined);
  assert.equal(parseCache(null, 'P1'), undefined);
});

test('Model.seed shows cached data without beating a real fetch', () => {
  const m = new Model();
  const fetchTicket = m.nextTicket();
  m.seed([cm('old')]); // cache first paint while the fetch is still in flight
  assert.deepEqual(m.view(0).map(c => c.threadId), ['old']);
  assert.equal(m.applyFetch(fetchTicket, [cm('new')]), true); // the fetch still lands
  assert.deepEqual(m.view(0).map(c => c.threadId), ['new']);
});

test('clipForThread: short comments untouched, long ones cut with an ellipsis, expanded ones whole, code fences closed', () => {
  assert.deepEqual(clipForThread('short', false), { text: 'short', clipped: false, long: false });
  const manyLines = Array.from({ length: COLLAPSE_LINES + 4 }, (_, i) => `line ${i}`).join('\n');
  const c1 = clipForThread(manyLines, false);
  assert.equal(c1.clipped, true);
  assert.equal(c1.text.split('\n').length, COLLAPSE_LINES);
  assert.ok(c1.text.endsWith(' …'));
  assert.equal(clipForThread(manyLines, true).text, manyLines); // expanded: all of it
  assert.equal(clipForThread(manyLines, true).long, true); // still offers "Show less"
  const c2 = clipForThread('word '.repeat(300), false);
  assert.ok(c2.text.length <= COLLAPSE_CHARS + 3 && c2.clipped);
  const fenced = 'intro\n```\n' + 'x\n'.repeat(20) + '```\n';
  assert.equal((clipForThread(fenced, false).text.match(/```/g) ?? []).length % 2, 0, 'the clipped text must not leave a code block open');
  assert.equal(clipForThread('a\r\nb', false).text, 'a\nb');
});

test('visibleIndices: short threads whole; tall ones keep the first and the latest that fit; the latest is always shown', () => {
  assert.deepEqual(visibleIndices([3, 3, 3]), [0, 1, 2]);
  assert.deepEqual(visibleIndices([]), []);
  const tall = Array(10).fill(3); // 30 lines > 24
  const idx = visibleIndices(tall);
  assert.equal(idx[0], 0);
  assert.equal(idx.at(-1), 9);
  assert.ok(idx.length < 10 && idx.reduce((n, i) => n + tall[i], 0) <= THREAD_MAX_LINES);
  assert.deepEqual(idx.slice(1), Array.from({ length: idx.length - 1 }, (_, k) => 10 - (idx.length - 1) + k)); // a contiguous tail
  assert.deepEqual(visibleIndices([3, 40, 3], 10), [0, 2]); // a huge middle comment is hidden
  assert.deepEqual(visibleIndices([3, 3, 40], 10), [0, 2]); // the latest stays even if it alone busts the budget
  assert.equal(messageHeight('one line'), 3);
  assert.equal(messageHeight('x\n'.repeat(30)), COLLAPSE_LINES + 2);
});

test('authorOf: name, else first+last, else email, else unknown; tolerates a missing message', () => {
  assert.equal(authorOf(undefined), 'unknown');
  assert.equal(authorOf({ id: '1', content: '', user: { name: 'Ada' } }), 'Ada');
  assert.equal(authorOf({ id: '1', content: '', user: { first_name: 'Ada', last_name: 'L' } }), 'Ada L');
  assert.equal(authorOf({ id: '1', content: '', user: { email: 'a@b.c' } }), 'a@b.c');
});

/** What VS Code does when a file changes on disk (a `git pull`): ONE edit from the first changed line to the last. */
function reloadEdit(before: string, after: string): TextChange {
  const a = before.split('\n');
  const b = after.split('\n');
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const offset = a.slice(0, pre).join('\n').length + (pre ? 1 : 0);
  const removed = a.slice(pre, a.length - suf).join('\n');
  const inserted = b.slice(pre, b.length - suf).join('\n');
  return { offset, length: removed.length, text: inserted };
}

/** Where does a comment anchored on `needle` end up after `before` becomes `after` (as a pull would reload it)? */
function afterPull(before: string, after: string, needle: string, nth = 0) {
  let start = -1;
  for (let i = 0; i <= nth; i++) start = before.indexOf(needle, start + 1);
  const r = reanchor(after, start, start + needle.length, needle, [reloadEdit(before, after)]);
  return { ...r, line: after.slice(0, r.start).split('\n').length, text: after.slice(r.start, r.end) };
}

test('a pull that adds lines ABOVE the commented text: the comment moves down with it', () => {
  const before = 'intro\nThe quick brown fox.\nFinal.\n';
  const after = 'intro\nnew line from a collaborator\nanother new line\nThe quick brown fox.\nFinal.\n';
  const r = afterPull(before, after, 'quick brown');
  assert.deepEqual([r.found, r.text, r.line], [true, 'quick brown', 4]);
});

test('a pull that changes lines AROUND the commented text (one big reload edit covering it): still found', () => {
  const before = 'one\ntwo\nThe quick brown fox.\nfour\nfive\n';
  const after = 'ONE\nTWO\nThe quick brown fox.\nFOUR\nFIVE\n'; // first and last lines changed: the edit spans the commented line
  const r = afterPull(before, after, 'quick brown');
  assert.deepEqual([r.found, r.text, r.line], [true, 'quick brown', 3]);
});

test('a pull that rewrites the commented text itself: the comment is marked lost, not moved to a wrong place', () => {
  const before = 'one\nThe quick brown fox.\nthree\n';
  const after = 'one\nThe slow green fox.\nthree\n';
  const r = afterPull(before, after, 'quick brown');
  assert.equal(r.found, false); // thread label: "Anchor lost"
});

test('a pull that moves the commented text far away: it follows, when the text is unique', () => {
  const before = 'The quick brown fox.\n' + 'filler\n'.repeat(20) + 'end\n';
  const after = 'filler\n'.repeat(20) + 'The quick brown fox.\nend\n';
  const r = afterPull(before, after, 'quick brown');
  assert.deepEqual([r.found, r.text, r.line], [true, 'quick brown', 21]);
});

test('KNOWN LIMIT: repeated text + a pull that rewrites the commented copy: it may jump to another copy', () => {
  const before = 'say hello\nsay hello\nsay hello\n';
  const after = 'say hello\nsay HELLO\nsay hello\n'; // the 2nd (commented) copy was rewritten by the pull
  const r = afterPull(before, after, 'hello', 1); // comment was on the 2nd "hello"
  assert.equal(r.found, true); // nearest remaining copy: the comment now sits on a DIFFERENT line than before
  assert.notEqual(r.line, 2);
});

import { groupChanges, locateSuggestion, verbOf } from '../src/suggestions.ts';
import type { TrackedChange } from '@aloth/olcli';

// The live example: "memory as a function of the population size and" with tracked changes, as Overleaf returned it.
const LIVE = 'memory as a  population-size something  and of the';
const ch = (id: string, kind: 'insert' | 'delete', text: string, position: number): TrackedChange => {
  const end = kind === 'insert' ? position + text.length : position;
  return { id, docId: 'd', path: 'main.tex', position, line: 1, column: 1, kind, text, before: LIVE.slice(Math.max(0, position - 40), position), after: LIVE.slice(end, end + 40), author: { id: 'u', name: 'Ada L' } };
};
const liveChanges = [ch('c1', 'delete', 'function of the', 12), ch('c2', 'insert', 'population-size something', 13), ch('c3', 'delete', 'population', 38), ch('c4', 'delete', 'size', 39)];

test('groupChanges: a deletion right after an insertion is one "Changed" suggestion', () => {
  const g = groupChanges(liveChanges);
  assert.deepEqual(g.map(s => [verbOf(s), s.ids, s.deleted, s.inserted, s.author]), [
    ['Deleted', ['c1'], 'function of the', '', 'Ada L'],
    ['Changed', ['c2', 'c3'], 'population', 'population-size something', 'Ada L'],
    ['Deleted', ['c4'], 'size', '', 'Ada L'],
  ]);
});

test('locateSuggestion: found by its context after local edits, deletions are zero-width', () => {
  const [del, changed] = groupChanges(liveChanges);
  assert.deepEqual(locateSuggestion(LIVE, changed), { start: 13, end: 38, found: true });
  const edited = `NEW TEXT ${LIVE}`; // the user typed above it: Overleaf's offset is now 9 off
  assert.deepEqual(locateSuggestion(edited, changed), { start: 22, end: 47, found: true });
  assert.deepEqual(locateSuggestion(edited, del), { start: 21, end: 21, found: true });
  // the context was edited, the inserted text was not: still found by the inserted text
  assert.equal(locateSuggestion('xx population-size something yy', changed).found, true);
  assert.equal(locateSuggestion('nothing like it', del).found, false);
});

test('model: accepted/rejected suggestions stay hidden until the server drops them; cache keeps changes', () => {
  const m = new Model();
  m.applyFetch(m.nextTicket(), [], liveChanges);
  assert.equal(m.suggestions().length, 3);
  m.setHandled(['c2', 'c3'], true);
  assert.deepEqual(m.suggestions().map(s => s.id), ['c1', 'c4']);
  m.setHandled(['c2', 'c3'], false); // the write failed: shown again
  assert.equal(m.suggestions().length, 3);
  m.setHandled(['c2', 'c3'], true);
  m.applyFetch(m.nextTicket(), [], liveChanges.filter(c => c.id !== 'c2' && c.id !== 'c3'));
  assert.deepEqual(m.suggestions().map(s => s.id), ['c1', 'c4']);
  m.applyFetch(m.nextTicket(), [], liveChanges); // Overleaf still lists them (the accept did not take): back after the TTL
  m.setHandled(['c2', 'c3'], true, 0);
  assert.equal(m.suggestions(INTENT_TTL_MS - 1).length, 2);
  assert.equal(m.suggestions(INTENT_TTL_MS).length, 3);
  const file = serializeCache('P1', [], 1, liveChanges);
  assert.equal(parseCache(file, 'P1')?.changes.length, 4);
  assert.equal(parseCache({ ...file, changes: [{ id: 'x' }] }, 'P1'), undefined);
  assert.equal(parseCache({ v: 1, projectId: 'P1', at: 1, comments: [] }, 'P1'), undefined); // a v1 cache: refetch
});

import { applyEdit, store, restore, type LocalChange, type Edit } from '../src/review.ts';

/** Type a sequence of edits into `text` (Reviewing on unless said otherwise); returns the text and the suggestions. */
function review(text: string, edits: (Edit & { off?: boolean })[], start: LocalChange[] = []) {
  let n = 0;
  let list = start;
  for (const e of edits) {
    list = applyEdit(list, text, e, !e.off, () => `L${++n}`);
    text = text.slice(0, e.offset) + e.text + text.slice(e.offset + e.length);
  }
  return { text, list: list.map(c => [c.kind, c.at, c.text]) };
}

test('review: typing makes one insertion; deleting your own typing just shrinks it', () => {
  assert.deepEqual(review('ab', [{ offset: 1, length: 0, text: 'X' }, { offset: 2, length: 0, text: 'Y' }]), { text: 'aXYb', list: [['insert', 1, 'XY']] });
  assert.deepEqual(review('ab', [{ offset: 1, length: 0, text: 'XY' }, { offset: 2, length: 1, text: '' }]), { text: 'aXb', list: [['insert', 1, 'X']] });
  assert.deepEqual(review('ab', [{ offset: 1, length: 0, text: 'X' }, { offset: 1, length: 1, text: '' }]), { text: 'ab', list: [] });
});

test('review: backspacing other text makes one marker; typing there makes "Changed"', () => {
  // "the old cat": backspace "old" one letter at a time, then type "new"
  const r = review('the old cat', [{ offset: 6, length: 1, text: '' }, { offset: 5, length: 1, text: '' }, { offset: 4, length: 1, text: '' }, { offset: 4, length: 0, text: 'new' }]);
  assert.deepEqual(r, { text: 'the new cat', list: [['insert', 4, 'new'], ['delete', 7, 'old']] });
  // select "old" and type over it: the same result
  assert.deepEqual(review('the old cat', [{ offset: 4, length: 3, text: 'new' }]), r);
});

test('review: forward delete merges too; undo (typing the deleted text back) removes the marker', () => {
  assert.deepEqual(review('abcd', [{ offset: 1, length: 1, text: '' }, { offset: 1, length: 1, text: '' }]), { text: 'ad', list: [['delete', 1, 'bc']] });
  assert.deepEqual(review('abcd', [{ offset: 1, length: 2, text: '' }, { offset: 1, length: 0, text: 'bc' }]), { text: 'abcd', list: [] });
});

test('review: a deletion across your own insertion keeps only the other text in the marker', () => {
  // "aXXb" where XX is our insertion; delete "XXb" -> only "b" was real text
  const r = review('ab', [{ offset: 1, length: 0, text: 'XX' }, { offset: 1, length: 3, text: '' }]);
  assert.deepEqual(r, { text: 'a', list: [['delete', 1, 'b']] });
});

test('review: edits with Reviewing off only move the suggestions', () => {
  const r = review('abc', [{ offset: 2, length: 0, text: 'X' }, { offset: 0, length: 0, text: '__', off: true }, { offset: 0, length: 1, text: '', off: true }]);
  assert.deepEqual(r, { text: '_abXc', list: [['insert', 3, 'X']] });
});

test('review: stored changes are found again after the text around them moved', () => {
  const text = 'intro. the new cat sat.';
  const list: LocalChange[] = [{ id: 'a', kind: 'insert', at: 11, text: 'new' }, { id: 'b', kind: 'delete', at: 14, text: 'old' }];
  const moved = `NEW FIRST LINE\n${text}`;
  assert.deepEqual(restore(store(list, text), moved).map(c => [c.kind, c.at, c.text]), [['insert', 26, 'new'], ['delete', 29, 'old']]);
  assert.deepEqual(restore(store(list, text), 'something else entirely'), []);
});

import { buildSnapshot, snapshotPath, writeSnapshot } from '../src/snapshot.ts';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

test('buildSnapshot: comments and suggestions by file and line, authors and dates readable, paths without the leading slash', () => {
  const c = (threadId: string, path: string, line: number, resolved = false) => ({
    threadId, docId: 'd', path, position: 0, line, column: 0, selectedText: 'sel', resolved,
    messages: [{ id: 'm', content: 'Please cite X', timestamp: 1_700_000_000_000, user: { first_name: 'Ada', last_name: 'L' } }],
  });
  const snap = buildSnapshot('p1', [c('t2', '/main.tex', 9, true), c('t1', '/main.tex', 3), c('t0', '/a/intro.tex', 20)], [
    { id: 'i1', docId: 'd', path: '/main.tex', kind: 'insert', position: 5, line: 4, column: 0, text: 'new', author: { id: 'u', name: 'Bo' }, timestamp: '2026-01-02T03:04:05.000Z' },
  ], Date.UTC(2026, 0, 1));
  assert.equal(snap.projectId, 'p1');
  assert.equal(snap.fetchedAt, '2026-01-01T00:00:00.000Z');
  assert.deepEqual(snap.comments.map(x => [x.file, x.line, x.threadId, x.resolved]), [['a/intro.tex', 20, 't0', false], ['main.tex', 3, 't1', false], ['main.tex', 9, 't2', true]]);
  assert.deepEqual(snap.comments[0].messages, [{ author: 'Ada L', date: '2023-11-14T22:13:20.000Z', text: 'Please cite X' }]);
  assert.deepEqual(snap.suggestions, [{ id: 'i1', file: 'main.tex', line: 4, author: 'Bo', date: '2026-01-02T03:04:05.000Z', deleted: '', inserted: 'new' }]);
});

test('snapshotPath: only inside the project folder', () => {
  assert.equal(snapshotPath('/p', '.overleaf-comments.json'), resolve('/p/.overleaf-comments.json'));
  assert.equal(snapshotPath('/p', 'out/c.json'), resolve('/p/out/c.json'));
  assert.equal(snapshotPath('/p', '../c.json'), undefined);
  assert.equal(snapshotPath('/p', '/tmp/c.json'), undefined);
  assert.equal(snapshotPath('/p', '  '), undefined);
});

test('writeSnapshot: whole file, excluded from git once, so git status stays clean', async () => {
  const root = mkdtempSync(join(tmpdir(), 'olc-snap-'));
  execFileSync('git', ['init', '-q'], { cwd: root });
  const target = join(root, '.overleaf-comments.json');
  await writeSnapshot(root, target, { a: 1 });
  await writeSnapshot(root, target, { a: 2 });
  assert.deepEqual(JSON.parse(readFileSync(target, 'utf8')), { a: 2 });
  const exclude = readFileSync(join(root, '.git/info/exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter(l => l === '/.overleaf-comments.json*').length, 1);
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }), '');
});

import { afterSend } from '../src/suggestions.ts';

test('afterSend: only "not pushed yet" and "not found" keep a local suggestion; not-tracked warns', () => {
  assert.deepEqual((['done', 'already-tracked', 'unchanged', 'invalid', 'not-pushed', 'not-found', 'not-tracked'] as const).map(afterSend),
    ['drop', 'drop', 'drop', 'drop', 'keep', 'keep', 'warn']);
});
