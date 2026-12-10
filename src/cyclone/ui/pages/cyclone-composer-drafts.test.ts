import assert from 'node:assert/strict';
import test from 'node:test';
import { createCycloneComposerDrafts } from './cyclone-composer-drafts';

test('a rejected queued handoff restores the unaccepted text and the pending tail before a newer draft', () => {
  const drafts = createCycloneComposerDrafts();
  drafts.set('one', 'seat:member', 'new text');
  drafts.set('two', 'seat:member', 'other workshop');
  let drains = 0;
  const rejected = drafts.submitQueued('one', 'seat:member', 'queue head', () => {
    drains++;
    return ['queue tail'];
  });
  rejected.reject?.();
  rejected.reject?.();
  assert.equal(drains, 1);
  assert.equal(drafts.get('one', 'seat:member')?.text, 'queue head\nqueue tail\nnew text');
  assert.equal(drafts.get('two', 'seat:member')?.text, 'other workshop');
  const accepted = drafts.submitQueued('one', 'seat:member', 'accepted input', () => {
    assert.fail('Accepted inputs must not be restored');
  });
  accepted.accept();
  accepted.reject?.();
  const discarded = drafts.submitQueued('one', 'seat:member', 'deleted input', () => []);
  drafts.discard('one', 'seat:member');
  discarded.reject?.();
  assert.equal(drafts.get('one', 'seat:member'), undefined);
});

test('群聊、助理、工位和主管草稿按工作室和会话分别归属', () => {
  const drafts = createCycloneComposerDrafts();
  drafts.set('one', 'room:member', '公开');
  drafts.set('one', 'chair:member', '私聊');
  drafts.set('one', 'seat:member', '工位');
  drafts.set('one', 'supervisor', '主管甲');
  drafts.set('two', 'supervisor', '主管乙');
  assert.equal(drafts.get('one', 'room:member')?.text, '公开');
  assert.equal(drafts.get('one', 'chair:member')?.text, '私聊');
  assert.equal(drafts.get('one', 'seat:member')?.text, '工位');
  assert.equal(drafts.get('one', 'supervisor')?.text, '主管甲');
  assert.equal(drafts.get('two', 'supervisor')?.text, '主管乙');
  assert.equal(drafts.get('two', 'chair:member'), undefined);
  drafts.clearWorkshop('one');
  assert.equal(drafts.hasWorkshop('one'), false);
  assert.equal(drafts.hasRoom('one', 'member'), false);
  assert.equal(drafts.get('two', 'supervisor')?.text, '主管乙');
});

test('已受理响应仅清理当时提交的版本，未受理和新输入保留', () => {
  const drafts = createCycloneComposerDrafts();
  drafts.set('one', 'seat:member', '原稿');
  const first = drafts.get('one', 'seat:member')!;
  const sent = drafts.submit('one', 'seat:member', first);
  assert.equal(drafts.get('one', 'seat:member'), first);
  drafts.set('one', 'seat:member', '新稿');
  drafts.set('one', 'seat:member', '原稿');
  sent.accept();
  assert.equal(drafts.get('one', 'seat:member')?.text, '原稿');
  assert.notEqual(drafts.get('one', 'seat:member'), first);
  drafts.submit('one', 'seat:member', drafts.get('one', 'seat:member')!).accept();
  assert.equal(drafts.hasWorkshop('one'), false);
});

test('草稿标签只跟随非空白状态，助理草稿在所属群聊上可见', () => {
  const drafts = createCycloneComposerDrafts();
  const initial = drafts.markerVersion();
  drafts.set('one', 'chair:member', ' \n');
  assert.equal(drafts.markerVersion(), initial);
  assert.equal(drafts.hasRoom('one', 'member'), false);
  drafts.set('one', 'chair:member', '准备问');
  assert.equal(drafts.markerVersion(), initial + 1);
  assert.equal(drafts.hasRoom('one', 'member'), true);
  drafts.set('one', 'chair:member', text => text + '这个问题');
  assert.equal(drafts.markerVersion(), initial + 1);
  drafts.set('one', 'chair:member', '');
  assert.equal(drafts.markerVersion(), initial + 2);
  assert.equal(drafts.hasRoom('one', 'member'), false);
});
