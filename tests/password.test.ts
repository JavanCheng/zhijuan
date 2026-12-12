import assert from 'node:assert/strict';
import test from 'node:test';
import { hashPassword, verifyPassword } from '../server/password.ts';

test('scrypt 密码哈希可验证，且不同盐产生不同密文', () => {
  const first = hashPassword('correct horse battery staple');
  const second = hashPassword('correct horse battery staple');
  assert.notEqual(first, second);
  assert.equal(verifyPassword('correct horse battery staple', first), true);
  assert.equal(verifyPassword('wrong password', first), false);
  assert.equal(verifyPassword('anything', 'not-a-hash'), false);
});
