import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mergeDiscussionRoom, mergeDiscussionSummaryIntoRoom, mergeDiscussionMessageIntoRoom,
  mergeDiscussionSummaryList, toDiscussionSummary,
} from '../src/utils/discussionMerge.ts';

test('late send response cannot undo a WS completion or pin, even in the same millisecond', () => {
  const first = {id:'a',roomId:'x',seq:1,content:'question'};
  const sent = {id:'x',revision:1,updatedAt:'now',status:'running',messages:[first],messageCount:1};
  const done = {...sent,revision:3,status:'idle',messageCount:2};
  let room = mergeDiscussionMessageIntoRoom(sent,{id:'b',roomId:'x',seq:2,content:'answer'});
  room = mergeDiscussionSummaryIntoRoom(room,toDiscussionSummary(done));
  room = mergeDiscussionMessageIntoRoom(room,{...first,pinned:true,roomRevision:4});
  room = mergeDiscussionSummaryIntoRoom(room,{...toDiscussionSummary(done),revision:4});
  room = mergeDiscussionMessageIntoRoom(room,{...first,roomRevision:1});
  const current = mergeDiscussionRoom(room,sent);
  assert.equal(current.status,'idle');
  assert.deepEqual(current.messages.map(m=>m.id),['a','b']);
  assert.equal(current.messages[0].pinned,true);
  assert.equal(mergeDiscussionSummaryList([toDiscussionSummary(current)], [toDiscussionSummary(sent)])[0].status,'idle');
  assert.equal(mergeDiscussionSummaryIntoRoom(current,toDiscussionSummary(sent)), current);
});

test('legacy room gains a revision; messages for another room are ignored', () => {
  const old = {id:'x',updatedAt:'2026-12-14',messages:[],messageCount:0};
  const latest = {...old,revision:1};
  assert.equal(mergeDiscussionRoom(old,latest).revision,1);
  assert.equal(mergeDiscussionMessageIntoRoom(latest,{roomId:'different'}),latest);
});
