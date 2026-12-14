import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PUBLIC_READ_ROOMS,
    buildRoomFilterClause,
    isGuestReadEnabled,
    isPublicRoom,
    requireGuestOrPublic
} from '../middleware/guestMode.js';
import { normalizeAuthReturnTo } from '../utils/authRedirect.js';

function runAccessMiddleware(envValue) {
    if (envValue === undefined) {
        delete process.env.GOSTINAYA_GUEST_MODE;
    } else {
        process.env.GOSTINAYA_GUEST_MODE = envValue;
    }

    const result = { next: false, redirect: null };
    const req = { session: {} };
    const res = { redirect(value) { result.redirect = value; return value; } };

    requireGuestOrPublic(req, res, () => { result.next = true; });

    delete process.env.GOSTINAYA_GUEST_MODE;
    return result;
}

test('guest access disabled redirects visitors to sign in (legacy behavior)', () => {
    assert.equal(isGuestReadEnabled(), false);
    assert.equal(runAccessMiddleware(undefined).redirect, '/gostinaya/login');
    assert.equal(runAccessMiddleware('off').redirect, '/gostinaya/login');
});

test('guest access enabled lets visitors read public rooms', () => {
    const result = runAccessMiddleware('on');
    assert.equal(result.next, true);
    assert.equal(result.redirect, null);
});

test('only articles and news are public rooms', () => {
    assert.deepEqual(PUBLIC_READ_ROOMS, ['articles', 'news']);
    assert.equal(isPublicRoom('articles'), true);
    assert.equal(isPublicRoom('news'), true);
    assert.equal(isPublicRoom('discussions'), false);
    assert.equal(isPublicRoom('members'), false);
    assert.equal(isPublicRoom(undefined), false);
});

test('room filter clause whitelists rooms and never matches when empty', () => {
    const filtered = buildRoomFilterClause(['articles', 'news']);
    assert.equal(filtered.clause, ' AND t.room IN (?, ?)');
    assert.deepEqual(filtered.params, ['articles', 'news']);

    const unfiltered = buildRoomFilterClause(null);
    assert.equal(unfiltered.clause, '');
    assert.deepEqual(unfiltered.params, []);

    const customColumn = buildRoomFilterClause(['news'], 't2.room');
    assert.equal(customColumn.clause, ' AND t2.room IN (?)');
});

test('returnTo whitelist covers guest-readable destinations only', () => {
    assert.equal(normalizeAuthReturnTo('/gostinaya/topic/12'), '/gostinaya/topic/12');
    assert.equal(normalizeAuthReturnTo('/gostinaya/article/abc-123'), '/gostinaya/article/abc-123');
    assert.equal(normalizeAuthReturnTo('/gostinaya/member/7'), '/gostinaya/member/7');
    assert.equal(normalizeAuthReturnTo('/gostinaya/members'), '/gostinaya/members');
    assert.equal(normalizeAuthReturnTo('/gostinaya/hall'), '/gostinaya/hall');
    assert.equal(normalizeAuthReturnTo('/gostinaya/discussions'), '/gostinaya/discussions');

    // Profiles and notifications stay auth-only: no returnTo round-trip.
    assert.equal(normalizeAuthReturnTo('/gostinaya/profile'), '');
    assert.equal(normalizeAuthReturnTo('/gostinaya/notifications'), '');

    // Open-redirect guards stay closed.
    assert.equal(normalizeAuthReturnTo('https://evil.example/x'), '');
    assert.equal(normalizeAuthReturnTo('//evil.example'), '');
    assert.equal(normalizeAuthReturnTo('/gostinaya/../../etc'), '');
});
