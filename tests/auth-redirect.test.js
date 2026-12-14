import test from 'node:test';
import assert from 'node:assert/strict';
import { addReturnTo, normalizeAuthReturnTo } from '../utils/authRedirect.js';

test('accepts only internal article and topic return paths', () => {
    assert.equal(
        normalizeAuthReturnTo('/gostinaya/article/6a58c93588cc33000189a025'),
        '/gostinaya/article/6a58c93588cc33000189a025'
    );
    assert.equal(
        normalizeAuthReturnTo('/gostinaya/topic/26#message-10'),
        '/gostinaya/topic/26#message-10'
    );
    assert.equal(normalizeAuthReturnTo('https://evil.example'), '');
    assert.equal(normalizeAuthReturnTo('//evil.example'), '');

    // Guest mode 2.0: guests bounce to sign-in from member pages and rooms,
    // so those paths are now valid return targets after login.
    assert.equal(normalizeAuthReturnTo('/gostinaya/hall'), '/gostinaya/hall');
    assert.equal(normalizeAuthReturnTo('/gostinaya/member/7'), '/gostinaya/member/7');
    assert.equal(normalizeAuthReturnTo('/gostinaya/discussions'), '/gostinaya/discussions');

    // Still closed: profile/notifications are never a guest destination.
    assert.equal(normalizeAuthReturnTo('/gostinaya/profile'), '');
    assert.equal(normalizeAuthReturnTo('/gostinaya/notifications'), '');
});

test('adds a safely encoded return path to an auth URL', () => {
    assert.equal(
        addReturnTo('/gostinaya/login', '/gostinaya/topic/70?lang=en'),
        '/gostinaya/login?returnTo=%2Fgostinaya%2Ftopic%2F70%3Flang%3Den'
    );
    assert.equal(
        addReturnTo('/gostinaya/login', '/gostinaya/article/post-id'),
        '/gostinaya/login?returnTo=%2Fgostinaya%2Farticle%2Fpost-id'
    );
});
