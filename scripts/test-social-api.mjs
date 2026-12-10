import 'dotenv/config';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import pg from 'pg';

const base = process.env.TEST_API_URL || 'http://127.0.0.1:3001';
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const suffix = randomBytes(5).toString('hex');
const users = [];
const original = (await pool.query('SELECT * FROM social_config')).rows;

async function request(path, method = 'GET', body, cookie = '') {
  const response = await fetch(base + '/api' + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await response.json();
  return { status: response.status, data, cookie: response.headers.get('set-cookie')?.split(';')[0] || cookie };
}

try {
  const admin = await request('/auth/login', 'POST', { login: process.env.ADMIN_LOGIN, password: process.env.ADMIN_PASSWORD });
  assert.equal(admin.status, 200);
  const user = await request('/auth/register', 'POST', { login: `test_${suffix}`, password: `SafePassword-${suffix}` });
  assert.equal(user.status, 200);
  users.push(`test_${suffix}`);
  assert.equal((await request('/learning/import', 'POST', { progress: {}, dailyStats: { date: '2026-12-10', newWordsToday: 0 }, customWords: [] }, user.cookie)).status, 200);
  assert.deepEqual((await request('/learning', 'GET', undefined, user.cookie)).data.progress, {});

  const claimed = await request('/words/claim', 'POST', { ids: Array.from({ length: 31 }, (_, i) => `test-word-${i}`) }, user.cookie);
  assert.equal(claimed.status, 200);
  assert.equal(claimed.data.accepted.length, 30);
  assert.equal(claimed.data.used, 30);
  assert.equal(claimed.data.full, false);

  await request('/admin/config/instagram', 'PUT', { profileUrl: 'https://instagram.com/example', postUrl: 'https://instagram.com/p/example', externalId: '' }, admin.cookie);
  await request('/admin/config/telegram', 'PUT', { profileUrl: 'https://t.me/example', postUrl: '', externalId: '-1001234567890' }, admin.cookie);
  await request('/admin/config/tiktok', 'PUT', { profileUrl: 'https://tiktok.com/@example', postUrl: 'https://tiktok.com/@example/video/1', externalId: '' }, admin.cookie);
  const instagram = await request('/social/requests', 'POST', { platform: 'instagram', handle: `test.${suffix}` }, user.cookie);
  assert.equal(instagram.status, 201);
  const auto = await request(`/admin/requests/${instagram.data.id}/auto-check`, 'POST', {}, admin.cookie);
  assert.equal(auto.status, 200);
  assert.equal(auto.data.follow[0], 'unavailable');
  assert.equal(auto.data.like[0], 'unavailable');
  const beforeDecision = await request('/me', 'GET', undefined, user.cookie);
  assert.equal(beforeDecision.data.access.full, false);
  const instagramDecision = await request(`/admin/requests/${instagram.data.id}/decision`, 'POST', { decision: 'approved', checks: { follow: true, like: true, comment: true } }, admin.cookie);
  assert.equal(instagramDecision.status, 200);

  const telegram = await request('/social/requests', 'POST', { platform: 'telegram' }, user.cookie);
  assert.equal(telegram.status, 201);
  const premature = await request(`/admin/requests/${telegram.data.id}/decision`, 'POST', { decision: 'approved', checks: { follow: true }, externalId: '123' }, admin.cookie);
  assert.equal(premature.status, 400);
  await pool.query('UPDATE social_requests SET external_id=$1 WHERE id=$2', [`123${suffix}`, telegram.data.id]);
  const telegramDecision = await request(`/admin/requests/${telegram.data.id}/decision`, 'POST', { decision: 'approved', checks: { follow: true } }, admin.cookie);
  assert.equal(telegramDecision.status, 200);
  const afterDecision = await request('/me', 'GET', undefined, user.cookie);
  assert.equal(afterDecision.data.access.full, true);
  const extra = await request('/words/claim', 'POST', { ids: ['test-word-30'] }, user.cookie);
  assert.deepEqual(extra.data.accepted, ['test-word-30']);

  const tiktok = await request('/social/requests', 'POST', { platform: 'tiktok', handle: `test.${suffix}` }, user.cookie);
  assert.equal(tiktok.status, 201);
  const tiktokAuto = await request(`/admin/requests/${tiktok.data.id}/auto-check`, 'POST', {}, admin.cookie);
  assert.equal(tiktokAuto.data.comment[0], 'unavailable');
  const tiktokDecision = await request(`/admin/requests/${tiktok.data.id}/decision`, 'POST', { decision: 'approved', checks: { follow: true, like: true, comment: true } }, admin.cookie);
  assert.equal(tiktokDecision.status, 200);
  assert.equal((await request('/me', 'GET', undefined, user.cookie)).data.access.bonus, true);
  assert.equal((await request(`/admin/requests/${tiktok.data.id}/decision`, 'POST', { decision: 'revoked', note: 'test' }, admin.cookie)).status, 200);
  assert.equal((await request('/me', 'GET', undefined, user.cookie)).data.access.bonus, false);

  const other = await request('/auth/register', 'POST', { login: `other_${suffix}`, password: `SafePassword-${suffix}` });
  assert.equal(other.status, 200);
  users.push(`other_${suffix}`);
  const duplicate = await request('/social/requests', 'POST', { platform: 'instagram', handle: `test.${suffix}` }, other.cookie);
  assert.equal(duplicate.status, 201);
  const duplicateDecision = await request(`/admin/requests/${duplicate.data.id}/decision`, 'POST', { decision: 'approved', checks: { follow: true, like: true, comment: true } }, admin.cookie);
  assert.equal(duplicateDecision.status, 409);
  console.log('Social access API smoke test passed');
} finally {
  for (const row of original) await pool.query('UPDATE social_config SET profile_url=$1,post_url=$2,external_id=$3 WHERE platform=$4', [row.profile_url, row.post_url, row.external_id, row.platform]);
  await pool.query('DELETE FROM users WHERE login = ANY($1)', [users]);
  await pool.end();
}
