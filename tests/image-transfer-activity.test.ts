import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ImageTransferActivities, type ImageTransferActivity } from '../packages/agent-host/src/image-transfer-activity.ts';
import type { BridgeTransportProgress } from '../packages/mcp-bridge/src/client.ts';

test('concurrent image calls retain completed bytes until the remaining call settles', t => {
  let now = 0; t.mock.method(performance, 'now', () => now);
  const events: ImageTransferActivity[] = [], activity = new ImageTransferActivities(value => events.push(value));
  t.after(() => activity.close());
  const update = (request_id: string, state: BridgeTransportProgress['state'], received_bytes: number) => {
    now += 500; activity.update({ request_id, tool: 'images_read', state, received_bytes, total_bytes: 1000 });
  };
  update('first', 'receiving', 0); update('second', 'receiving', 0);
  update('first', 'receiving', 1000); update('second', 'receiving', 250);
  update('first', 'complete', 1000);
  assert.deepEqual(events.at(-1), {phase:'transferring_images',received_bytes:1250,total_bytes:2000,transfer_state:'receiving'});
  update('second', 'waiting_connection', 250);
  assert.equal(events.at(-1)?.transfer_state, 'waiting_connection');
  update('second', 'receiving', 200); // A partial chunk retry cannot reduce received progress.
  assert.equal(events.at(-1)?.received_bytes, 1250);
  update('second', 'complete', 1000);
  assert.deepEqual(events.at(-1), {phase:'waiting_model'});
  assert.equal(events.filter(value => value.phase === 'waiting_model').length, 1);
  update('next-batch', 'receiving', 0);
  assert.equal(events.at(-1)?.total_bytes, 1000);
});

test('failed and cancelled image calls cannot clear another pending image or leak across turns', t => {
  const events: ImageTransferActivity[] = [], activity = new ImageTransferActivities(value => events.push(value));
  t.after(() => activity.close());
  activity.update({request_id:'one',tool:'video_frames',state:'receiving',received_bytes:0});
  activity.update({request_id:'two',tool:'images_read',state:'waiting_connection',received_bytes:20});
  activity.update({request_id:'one',tool:'video_frames',state:'failed',received_bytes:0});
  assert.equal(events.at(-1)?.phase, 'transferring_images');
  assert.equal(events.at(-1)?.transfer_state, 'waiting_connection');
  assert.equal(events.at(-1)?.total_bytes, undefined);
  activity.update({request_id:'two',tool:'images_read',state:'failed',received_bytes:20});
  assert.deepEqual(events.at(-1), {phase:'waiting_model'});
  activity.close(); const count = events.length;
  activity.update({request_id:'late',tool:'images_read',state:'receiving',received_bytes:0});
  assert.equal(events.length, count);
});

test('image activity emits only safe aggregate counters and ignores non-image tools', t => {
  const events: ImageTransferActivity[] = [], activity = new ImageTransferActivities(value => events.push(value));
  t.after(() => activity.close());
  activity.update({request_id:'private-request',tool:'commands_exec',state:'receiving',received_bytes:4});
  activity.update({request_id:'private-request',tool:'images_read',state:'receiving',received_bytes:-1});
  assert.deepEqual(events, []);
  activity.update({request_id:'private-request',tool:'images_read',state:'receiving',received_bytes:2,total_bytes:3});
  assert.deepEqual(Object.keys(events[0]).sort(), ['phase','received_bytes','total_bytes','transfer_state']);
  assert.doesNotMatch(JSON.stringify(events), /private-request/);
});
