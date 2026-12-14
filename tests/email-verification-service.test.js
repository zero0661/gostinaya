import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EmailVerificationService,
  hashVerificationToken
} from '../services/EmailVerificationServiceCore.js';

function harness({ consumedGuest = null } = {}) {
  const stored = [];
  const emails = [];
  const consumed = [];
  const cleared = [];
  const service = new EmailVerificationService({
    guests: {
      async saveEmailVerificationToken(id, tokenHash, expiresAt, sentAt, resendBefore) {
        stored.push({ id, tokenHash, expiresAt, sentAt, resendBefore });
        return true;
      },
      async consumeEmailVerificationToken(tokenHash, now) {
        consumed.push({ tokenHash, now });
        return consumedGuest;
      },
      async clearEmailVerificationToken(id, tokenHash) {
        cleared.push({ id, tokenHash });
        return true;
      }
    },
    async mailer(message) { emails.push(message); },
    appUrl: 'https://milenin.pro/',
    ttlMs: 1000,
    resendCooldownMs: 100,
    now: () => 5000
  });
  return { service, stored, emails, consumed, cleared };
}

test('verification stores only a token hash and sends a 24-hour confirmation link', async () => {
  const { service, stored, emails } = harness();
  await service.issue({
    id: 12,
    email: 'member@example.com',
    name: 'Пит Тест',
    language: 'ru'
  }, '/gostinaya/topic/9#message-4');

  assert.equal(stored.length, 1);
  assert.equal(stored[0].id, 12);
  assert.equal(stored[0].tokenHash.length, 64);
  assert.equal(stored[0].expiresAt, 6000);
  assert.equal(stored[0].sentAt, 5000);
  assert.equal(stored[0].resendBefore, 4900);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, 'member@example.com');
  assert.match(emails[0].subject, /Sign in to the Lounge/);
  assert.match(emails[0].text, /https:\/\/milenin\.pro\/gostinaya\/verify-email\?token=/);
  assert.doesNotMatch(emails[0].text, new RegExp(stored[0].tokenHash));
  assert.match(emails[0].text, /24 часа/);
});

test('verification hashes a valid token before consuming it', async () => {
  const guest = { id: 12, email: 'member@example.com' };
  const { service, consumed } = harness({ consumedGuest: guest });
  const token = 'a'.repeat(64);

  assert.equal(await service.verify(token), guest);
  assert.deepEqual(consumed, [{ tokenHash: hashVerificationToken(token), now: 5000 }]);
});

test('malformed verification tokens are rejected without a database lookup', async () => {
  const { service, consumed } = harness();
  assert.equal(await service.verify('not-a-token'), null);
  assert.equal(consumed.length, 0);
});

test('a mail failure clears the stored token so registration can be retried', async () => {
  const stored = [];
  const cleared = [];
  const service = new EmailVerificationService({
    guests: {
      async saveEmailVerificationToken(id, tokenHash) {
        stored.push({ id, tokenHash });
        return true;
      },
      async clearEmailVerificationToken(id, tokenHash) {
        cleared.push({ id, tokenHash });
        return true;
      }
    },
    async mailer() { throw new Error('SMTP unavailable'); },
    appUrl: 'https://milenin.pro',
    now: () => 5000
  });

  await assert.rejects(
    service.issue({ id: 12, email: 'member@example.com', name: 'Test', language: 'en' }),
    /SMTP unavailable/
  );
  assert.deepEqual(cleared, stored);
});

test('blocked accounts cannot request a sign-in link', async () => {
  const { service, stored, emails } = harness();
  assert.equal((await service.issue({ id: 12, is_blocked: 1 })).sent, false);
  assert.equal(stored.length, 0);
  assert.equal(emails.length, 0);
});


test('cooldown refuses delivery without invalidating the issued link; confirmation is single use', async () => {
  let current = null;
  let sentAt = null;
  let now = 100000;
  const messages = [];
  const guest = { id: 900001, email: 'fixture@example.invalid', name: 'Fixture' };
  const service = new EmailVerificationService({
    guests: {
      async saveEmailVerificationToken(id, hash, expiresAt, issuedAt, before) {
        if (sentAt !== null && sentAt > before) return false;
        current = { hash, expiresAt }; sentAt = issuedAt; return true;
      },
      async consumeEmailVerificationToken(hash, at) {
        if (!current || current.hash !== hash || current.expiresAt <= at) return null;
        current = null; return guest;
      }
    },
    mailer: async message => { messages.push(message); },
    appUrl: 'https://example.invalid', now: () => now
  });
  assert.equal((await service.issue(guest)).sent, true);
  const token = messages[0].text.match(/token=([a-f0-9]{64})/)[1];
  now += 59999;
  assert.equal((await service.issue(guest)).sent, false);
  assert.equal(messages.length, 1);
  assert.equal(await service.verify(token), guest);
  assert.equal(await service.verify(token), null);
  now += 1;
  assert.equal((await service.issue(guest)).sent, true);
  assert.equal(messages.length, 2);
});
