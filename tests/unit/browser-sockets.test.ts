import { expect, test } from 'bun:test';

import { isSocketUpkeep } from '@/lib/runtime/browser/sockets';

test('messages socket libraries send by themselves are not changes', () => {
  for (const message of [
    '',
    'ping',
    '2',
    '2probe',
    '40',
    '40/chat,{"token":"a"}',
    '{"type":"ping"}',
    '{"type":6}\u001e',
    '{"protocol":"json","version":1}\u001e',
    '[null,"5","phoenix","heartbeat",{}]',
    '["1","1","room:1","phx_join",{}]',
    '{"topic":"room:1","event":"phx_join","payload":{},"ref":"1"}',
    '{"command":"subscribe","identifier":"{\\"channel\\":\\"Room\\"}"}',
    '{"event":"pusher:subscribe","data":{"channel":"a"}}',
    '{"type":"connection_init","payload":{}}',
    '{"id":"1","type":"subscribe","payload":{"query":"subscription Posts { posts { id } }"}}',
    '{"id":"1","type":"start","payload":{"query":"query Posts { posts { id } }"}}',
  ])
    expect([message, isSocketUpkeep(message)]).toEqual([message, true]);
});

test('any other socket message may be a change', () => {
  for (const message of [
    'hello',
    '1',
    'null',
    '42["message","hi"]',
    '42/chat,["message","hi"]',
    '{"type":"ping","text":"hi"}',
    '{"type":"subscribe","email":"a@example.com"}',
    '{"command":"subscribe"}',
    '{"type":1,"target":"Send","arguments":["hi"]}\u001e',
    '["1","2","room:1","new_msg",{"body":"heartbeat"}]',
    '{"topic":"room:1","event":"new_msg","payload":{}}',
    '{"command":"message","identifier":"{}","data":"{}"}',
    '{"event":"client-message","data":{}}',
    '{"id":"1","type":"subscribe","payload":{"query":"mutation Post { post { id } }"}}',
    '{"id":"1","type":"subscribe","payload":{"query":"query A { a } mutation B { b }"}}',
    '{"id":"1","type":"subscribe","payload":{"extensions":{}}}',
  ])
    expect([message, isSocketUpkeep(message)]).toEqual([message, false]);
  expect(isSocketUpkeep(Buffer.from('ping'))).toBe(false);
});
