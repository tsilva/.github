import test from 'node:test';
import assert from 'node:assert/strict';
import {pair, encode, seal, opener} from './envelope.mjs';

test('one recipient and one invocation, no reusable plaintext', () => {
  const keys = pair(), other = pair(), ctx = 'synthetic';
  const plaintext = ['fixture-only'], sealed = seal(encode(keys.publicKey),ctx,plaintext,10000);
  assert(!sealed.includes(plaintext[0]));
  const consume = opener(keys.privateKey,ctx);
  assert.deepEqual(consume(sealed,10001),plaintext);
  assert.throws(()=>consume(sealed,10002));
  assert.throws(()=>opener(keys.privateKey,'other')(sealed,10002));
  assert.throws(()=>opener(other.privateKey,ctx)(sealed,10002));
  assert.throws(()=>opener(keys.privateKey,ctx)(sealed,100000));
  const parts = sealed.split('.');
  parts[2] = (parts[2][0]==='a'?'b':'a')+parts[2].slice(1);
  assert.throws(()=>opener(keys.privateKey,ctx)(parts.join('.'),10001));
});
