// Runs INSIDE the VS Code extension host (see test/host/run.ts multi): one workspace folder that holds two
// Overleaf clones (paper-a, paper-b) and a folder that is not one. The comments shown follow the file being edited.
import * as vscode from 'vscode';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProjectComment } from '@aloth/olcli';
import type { ExtensionApi } from '../../src/extension.ts';

const A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const comment = (id: string, selectedText: string, position: number): ProjectComment => ({
  threadId: id, docId: id, path: 'main.tex', position, line: 0, column: 0,
  selectedText, resolved: false, messages: [{ id, content: `note ${id}`, user: { name: 'Tester' } }],
});

export async function run(): Promise<void> {
  const ws = vscode.workspace.workspaceFolders![0].uri;
  const ext = vscode.extensions.getExtension<ExtensionApi>('fsx.overleaf-comments')!;
  const api = (await ext.activate())!;
  const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
  const until = async (what: string, ok: () => boolean) => {
    for (let i = 0; i < 100 && !ok(); i++) await sleep(50);
    assert.ok(ok(), `timed out: ${what}`);
  };
  const a = vscode.Uri.joinPath(ws, 'paper-a/main.tex');
  const b = vscode.Uri.joinPath(ws, 'paper-b/main.tex');
  const rootOf = (u: vscode.Uri) => vscode.Uri.joinPath(u, '..').fsPath;
  const fetched: string[] = [];
  const added: unknown[][] = [];
  const tried: string[] = []; // project id of every attempt to add a comment
  const replied: string[][] = [];
  let fetchMs: Record<string, number> = {}; // how slow Overleaf is, per project
  let addMs = 0;
  api.useClient({
    listReview: async (id: string) => {
      fetched.push(id);
      await sleep(fetchMs[id] ?? 0);
      return { comments: id === A ? [comment('ta', 'Alpha', 0)] : id === B ? [comment('tb', 'Beta', 0)] : [], changes: [] };
    },
    addComment: async (id: string, o: unknown) => {
      tried.push(id);
      await sleep(addMs);
      if (id === A) throw new Error('Selected text not found'); // paper-a: the text is not pushed yet
      added.push([id, o]);
      return comment('tn', 'Beta', 0);
    },
    postCommentMessage: async (id: string, _thread: string, text: string) => { await sleep(300); replied.push([id, text]); return null; },
  } as never);
  await vscode.workspace.getConfiguration('overleafComments').update('snapshotFile', '.overleaf-comments.json', vscode.ConfigurationTarget.Global);
  const snap = (dir: string) => { const f = join(ws.fsPath, dir, '.overleaf-comments.json'); return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : undefined; };
  await sleep(300); // the startup check: two clones, none in use yet, so nothing is chosen
  assert.equal(api.project(), undefined, 'a folder of several clones is not itself a project');

  // 1. a file of paper-a: its comments, from its own project id
  await vscode.window.showTextDocument(a);
  await until('paper-a in use', () => api.project() === rootOf(a) && api.threads().length === 1);
  assert.deepEqual(api.threads().map(t => [t.uri, t.threadId]), [[a.toString(), 'ta']]);
  assert.deepEqual(api.tree(), [{ file: 'main.tex', threads: ['note ta'] }], 'paths are relative to the clone, as Overleaf has them');
  assert.ok(fetched.includes(A));
  assert.match(api.status(), /Overleaf \(paper-a\)/);
  await until('paper-a snapshot', () => snap('paper-a')?.comments?.length === 1);
  assert.equal(snap('paper-a').projectId, A);
  assert.deepEqual(snap('paper-a').comments[0].messages.map((m: { text: string }) => m.text), ['note ta']);
  // ... and a comment on text paper-a's Overleaf does not have yet: kept as not synced
  const docA = await vscode.workspace.openTextDocument(a);
  const tA = api.newThread(a, new vscode.Range(docA.positionAt(0), docA.positionAt(5)));
  await vscode.commands.executeCommand('overleafComments.reply', { thread: tA, text: 'waits for a push' });
  await api.idle();
  assert.equal(api.unsynced(), 1);

  // 2. a file of paper-b: paper-a's threads go, paper-b's come
  await vscode.window.showTextDocument(b);
  await until('paper-b in use', () => api.threads().some(t => t.threadId === 'tb'));
  assert.deepEqual(api.threads().map(t => [t.uri, t.threadId]), [[b.toString(), 'tb']]);
  assert.ok(fetched.includes(B));
  assert.equal(api.unsynced(), 0, "paper-a's not-synced comment is put away, not sent to paper-b");
  await until('paper-b snapshot', () => snap('paper-b')?.projectId === B);
  assert.equal(snap('paper-a').projectId, A, "each clone keeps its own snapshot");

  // 3. a new comment goes to paper-b, with its path inside paper-b
  const doc = await vscode.workspace.openTextDocument(b);
  const at = doc.getText().indexOf('Beta');
  const t = api.newThread(b, new vscode.Range(doc.positionAt(at), doc.positionAt(at + 4)));
  await vscode.commands.executeCommand('overleafComments.reply', { thread: t, text: 'new one' });
  await api.idle();
  assert.equal(added.length, 1);
  assert.equal(added[0][0], B);
  assert.equal((added[0][1] as { filePath: string }).filePath, 'main.tex');

  // 4. a file outside any Overleaf clone: the project in use stays
  await vscode.window.showTextDocument(vscode.Uri.joinPath(ws, 'notes/todo.tex'));
  await sleep(300);
  assert.equal(api.project(), rootOf(b));

  // 5. back to paper-a
  await vscode.window.showTextDocument(a);
  await until('paper-a again', () => api.threads().some(x => x.threadId === 'ta'));
  assert.ok(!api.threads().some(x => x.threadId === 'tb'));
  await until("paper-a's not-synced comment is back", () => api.unsynced() === 1);
  assert.equal(added.length, 1, 'nothing of paper-a was sent to paper-b');

  // 6. the project changes while a comment on paper-a is still being sent (its text is not pushed): it waits for
  // paper-a, and paper-b is never asked to take it
  tried.length = 0;
  addMs = 400;
  const late = api.newThread(a, new vscode.Range(docA.positionAt(0), docA.positionAt(5)));
  await vscode.commands.executeCommand('overleafComments.reply', { thread: late, text: 'still being sent' });
  await sleep(100);
  await vscode.window.showTextDocument(b);
  await until('paper-b in use, comment still on its way', () => api.threads().some(x => x.threadId === 'tb'));
  await api.idle();
  addMs = 0;
  await vscode.commands.executeCommand('overleafComments.refresh'); // a fetch retries what waits for a push
  await api.idle();
  assert.equal(api.unsynced(), 0);
  assert.ok(tried.length > 0 && tried.every(id => id === A), `tried on: ${tried}`);
  await vscode.window.showTextDocument(a);
  await until('both not-synced comments are back', () => api.unsynced() === 2);
  await api.idle();

  // 7. replies queued for paper-a go to paper-a, also when paper-b is in use by the time they are sent
  const thread = api.thread(0);
  await vscode.commands.executeCommand('overleafComments.reply', { thread, text: 'one' });
  await vscode.commands.executeCommand('overleafComments.reply', { thread, text: 'two' });
  await vscode.window.showTextDocument(b);
  await until('paper-b in use, replies still on their way', () => api.threads().some(x => x.threadId === 'tb'));
  await api.idle();
  assert.deepEqual(replied, [[A, 'one'], [A, 'two']]);

  // 8. paper-a, a glance at paper-b while paper-a still loads, and back: paper-a stays in use
  fetchMs = { [A]: 400 };
  await vscode.window.showTextDocument(a);
  await sleep(100);
  await vscode.window.showTextDocument(b);
  await sleep(50);
  await vscode.window.showTextDocument(a);
  await sleep(1200);
  fetchMs = {};
  assert.equal(api.project(), rootOf(a));
  assert.ok(api.threads().some(x => x.threadId === 'ta') && !api.threads().some(x => x.threadId === 'tb'));
}
