import 'dotenv/config';
import express from 'express';
import pg from 'pg';
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const app = express();
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL || 'postgres://shigeci:shigeci@localhost:5432/shigeci' });
const port = Number(process.env.PORT || 3001);
const cookieName = 'shigeci_session';
const freeLimit = 30;
const maxSessionAge = 30 * 24 * 60 * 60 * 1000;

app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const origin = req.headers.origin;
    const host = req.headers.host;
    if (origin && (!host || new URL(origin).host !== host)) return res.status(403).json({ error: 'Недопустимый источник запроса' });
  }
  next();
});

const route = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const passwordHash = (password) => {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
};
const passwordMatches = (password, stored) => {
  const [salt, expected] = stored.split(':');
  if (!salt || !expected) return false;
  const actual = scryptSync(password, salt, 64);
  const expectedBytes = Buffer.from(expected, 'hex');
  return expectedBytes.length === actual.length && timingSafeEqual(actual, expectedBytes);
};
const cookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((part) => {
  const index = part.indexOf('=');
  return index < 0 ? ['', ''] : [part.slice(0, index).trim(), part.slice(index + 1).trim()];
}));

async function currentUser(req) {
  const token = cookies(req)[cookieName];
  if (!token) return null;
  const { rows } = await pool.query(
    'SELECT u.id, u.login, u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()',
    [sha(token)]
  );
  return rows[0] || null;
}
async function requireUser(req, res) {
  const user = await currentUser(req);
  if (!user) res.status(401).json({ error: 'Войдите в аккаунт' });
  return user;
}
async function requireAdmin(req, res) {
  const user = await requireUser(req, res);
  if (user && user.role !== 'admin') { res.status(403).json({ error: 'Доступ только администратору' }); return null; }
  return user;
}
async function accessFor(userId) {
  const { rows } = await pool.query(
    "SELECT platform FROM social_requests WHERE user_id=$1 AND status='approved' GROUP BY platform",
    [userId]
  );
  const platforms = rows.map((row) => row.platform);
  return { platforms, full: platforms.includes('telegram') && (platforms.includes('instagram') || platforms.includes('tiktok')), bonus: platforms.length === 3 };
}
const publicRequest = (row) => ({
  id: row.id, platform: row.platform, handle: row.handle, commentUrl: row.comment_url,
  code: row.code, status: row.status, createdAt: row.created_at, decidedAt: row.decided_at,
  decisionNote: row.decision_note, externalId: row.external_id,
});

const failedLogins = new Map();
app.post('/api/auth/register', route(async (req, res) => {
  const login = String(req.body.login || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!/^[a-z0-9_.-]{3,32}$/.test(login) || password.length < 10 || password.length > 200) {
    return res.status(400).json({ error: 'Логин: 3–32 латинских символа, цифры, точка, _ или -. Пароль: минимум 10 символов.' });
  }
  try {
    await pool.query('INSERT INTO users(id,login,password_hash) VALUES($1,$2,$3)', [randomUUID(), login, passwordHash(password)]);
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Логин занят' });
    throw error;
  }
  return loginUser(req, res, login, password);
}));

async function loginUser(req, res, login, password) {
  const key = `${req.ip}:${login}`;
  const state = failedLogins.get(key);
  if (state && state.count >= 8 && Date.now() - state.start < 15 * 60_000) return res.status(429).json({ error: 'Слишком много попыток. Повторите через 15 минут.' });
  const { rows } = await pool.query('SELECT id, password_hash FROM users WHERE login=$1', [login]);
  if (!rows[0] || !passwordMatches(password, rows[0].password_hash)) {
    failedLogins.set(key, { count: (state?.count || 0) + 1, start: state?.start || Date.now() });
    return res.status(401).json({ error: 'Неверный логин или пароль' });
  }
  failedLogins.delete(key);
  const token = randomBytes(32).toString('base64url');
  await pool.query('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES($1,$2,now()+interval \'30 days\')', [sha(token), rows[0].id]);
  res.cookie(cookieName, token, { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE === 'true', maxAge: maxSessionAge, path: '/' });
  res.json({ ok: true });
}
app.post('/api/auth/login', route(async (req, res) => loginUser(req, res, String(req.body.login || '').trim().toLowerCase(), String(req.body.password || ''))));
app.post('/api/auth/logout', route(async (req, res) => {
  const token = cookies(req)[cookieName];
  if (token) await pool.query('DELETE FROM sessions WHERE token_hash=$1', [sha(token)]);
  res.clearCookie(cookieName, { path: '/' });
  res.json({ ok: true });
}));
app.post('/api/auth/password', route(async (req, res) => {
  const user = await requireUser(req, res); if (!user) return;
  const oldPassword = String(req.body.oldPassword || '');
  const newPassword = String(req.body.newPassword || '');
  if (newPassword.length < 10 || newPassword.length > 200) return res.status(400).json({ error: 'Новый пароль: 10–200 символов' });
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [user.id]);
  if (!passwordMatches(oldPassword, rows[0].password_hash)) return res.status(403).json({ error: 'Неверный текущий пароль' });
  await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2', [passwordHash(newPassword), user.id]);
  const token = cookies(req)[cookieName];
  await pool.query('DELETE FROM sessions WHERE user_id=$1 AND token_hash<>$2', [user.id, sha(token)]);
  res.json({ ok: true });
}));

app.get('/api/social/config', route(async (_req, res) => {
  const { rows } = await pool.query('SELECT platform, profile_url AS "profileUrl", post_url AS "postUrl", external_id AS "externalId" FROM social_config ORDER BY platform');
  res.json(rows.map((row) => ({ ...row, botUsername: row.platform === 'telegram' ? process.env.TELEGRAM_BOT_USERNAME || '' : undefined })));
}));
app.get('/api/me', route(async (req, res) => {
  const user = await currentUser(req);
  if (!user) return res.json({ user: null, freeLimit });
  const [unlocks, requests] = await Promise.all([
    pool.query('SELECT word_id FROM word_unlocks WHERE user_id=$1', [user.id]),
    pool.query('SELECT * FROM social_requests WHERE user_id=$1 ORDER BY created_at DESC', [user.id]),
  ]);
  res.json({ user, freeLimit, unlockedIds: unlocks.rows.map((row) => row.word_id), access: await accessFor(user.id), requests: requests.rows.map(publicRequest) });
}));

app.get('/api/learning', route(async (req, res) => {
  const user = await requireUser(req, res); if (!user) return;
  const { rows } = await pool.query('SELECT progress, daily_stats AS "dailyStats", custom_words AS "customWords", updated_at AS "updatedAt" FROM learning_state WHERE user_id=$1', [user.id]);
  res.json(rows[0] || null);
}));
app.post('/api/learning/import', route(async (req, res) => {
  const user = await requireUser(req, res); if (!user) return;
  const { progress, dailyStats, customWords } = req.body;
  if (!progress || typeof progress !== 'object' || Array.isArray(progress) || !dailyStats || typeof dailyStats !== 'object' || Array.isArray(dailyStats) || !Array.isArray(customWords)) {
    return res.status(400).json({ error: 'Неверный формат прогресса' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user.id]);
    const existing = await client.query('SELECT 1 FROM learning_state WHERE user_id=$1', [user.id]);
    if (existing.rowCount) { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Прогресс уже импортирован' }); }
    await client.query('INSERT INTO learning_state(user_id,progress,daily_stats,custom_words) VALUES($1,$2,$3,$4)', [user.id, progress, dailyStats, customWords]);
    const ids = Object.keys(progress).filter((id) => id.length > 0 && id.length <= 100).slice(0, 10000);
    for (const id of ids) await client.query('INSERT INTO word_unlocks(user_id,word_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [user.id, id]);
    await client.query('COMMIT');
    res.json({ imported: ids.length });
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}));
app.put('/api/learning', route(async (req, res) => {
  const user = await requireUser(req, res); if (!user) return;
  const { progress, dailyStats, customWords } = req.body;
  if (!progress || typeof progress !== 'object' || Array.isArray(progress) || !dailyStats || typeof dailyStats !== 'object' || Array.isArray(dailyStats) || !Array.isArray(customWords)) {
    return res.status(400).json({ error: 'Неверный формат прогресса' });
  }
  await pool.query('INSERT INTO learning_state(user_id,progress,daily_stats,custom_words) VALUES($1,$2,$3,$4) ON CONFLICT(user_id) DO UPDATE SET progress=$2,daily_stats=$3,custom_words=$4,updated_at=now()', [user.id, progress, dailyStats, customWords]);
  res.json({ ok: true });
}));

app.post('/api/words/claim', route(async (req, res) => {
  const user = await requireUser(req, res); if (!user) return;
  const ids = Array.isArray(req.body.ids) ? [...new Set(req.body.ids.filter((id) => typeof id === 'string' && id.length >= 1 && id.length <= 100 && !/[\u0000-\u001f]/.test(id)))].slice(0, 100) : [];
  if (ids.length === 0) return res.status(400).json({ error: 'Укажите слова' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [user.id]);
    const existing = await client.query('SELECT word_id FROM word_unlocks WHERE user_id=$1', [user.id]);
    const allowed = new Set(existing.rows.map((row) => row.word_id));
    const { rows: grants } = await client.query("SELECT platform FROM social_requests WHERE user_id=$1 AND status='approved'", [user.id]);
    const platforms = grants.map((row) => row.platform);
    const full = platforms.includes('telegram') && (platforms.includes('instagram') || platforms.includes('tiktok'));
    const accepted = [];
    for (const id of ids) {
      if (allowed.has(id) || full || allowed.size < freeLimit) {
        if (!allowed.has(id)) {
          await client.query('INSERT INTO word_unlocks(user_id,word_id) VALUES($1,$2) ON CONFLICT DO NOTHING', [user.id, id]);
          allowed.add(id);
        }
        accepted.push(id);
      }
    }
    await client.query('COMMIT');
    res.json({ accepted, used: allowed.size, freeLimit, full });
  } catch (error) { await client.query('ROLLBACK'); throw error; }
  finally { client.release(); }
}));

app.post('/api/social/requests', route(async (req, res) => {
  const user = await requireUser(req, res); if (!user) return;
  const platform = String(req.body.platform || '');
  const handle = String(req.body.handle || '').trim().replace(/^@/, '').toLowerCase();
  const commentUrl = String(req.body.commentUrl || '').trim();
  if (!['telegram', 'instagram', 'tiktok'].includes(platform)) return res.status(400).json({ error: 'Неизвестная площадка' });
  if (platform !== 'telegram' && (!/^[a-z0-9._-]{2,40}$/.test(handle) || (commentUrl && !/^https:\/\//.test(commentUrl)))) {
    return res.status(400).json({ error: 'Укажите имя профиля и, если есть, ссылку на комментарий HTTPS' });
  }
  const { rows: configured } = await pool.query('SELECT profile_url,post_url FROM social_config WHERE platform=$1', [platform]);
  if (!configured[0]?.profile_url || (platform !== 'telegram' && !configured[0].post_url)) return res.status(409).json({ error: 'Ссылки для этой площадки ещё не настроены' });
  const code = randomBytes(5).toString('hex').toUpperCase();
  try {
    const { rows } = await pool.query('INSERT INTO social_requests(id,user_id,platform,handle,comment_url,code) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', [randomUUID(), user.id, platform, handle, commentUrl, code]);
    res.status(201).json(publicRequest(rows[0]));
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ error: 'Уже есть активная заявка на эту площадку' });
    throw error;
  }
}));

app.get('/api/admin/requests', route(async (req, res) => {
  if (!await requireAdmin(req, res)) return;
  const { rows } = await pool.query("SELECT r.*,u.login FROM social_requests r JOIN users u ON u.id=r.user_id ORDER BY CASE WHEN r.status='pending' THEN 0 ELSE 1 END,r.created_at DESC LIMIT 200");
  res.json(rows.map((row) => ({ ...publicRequest(row), login: row.login })));
}));
app.get('/api/admin/checks/:id', route(async (req, res) => {
  if (!await requireAdmin(req, res)) return;
  const { rows } = await pool.query('SELECT action,method,result,detail,checked_at AS "checkedAt" FROM verification_checks WHERE request_id=$1 ORDER BY checked_at DESC', [req.params.id]);
  res.json(rows);
}));
app.put('/api/admin/config/:platform', route(async (req, res) => {
  if (!await requireAdmin(req, res)) return;
  const platform = req.params.platform;
  if (!['telegram','instagram','tiktok'].includes(platform)) return res.status(400).json({ error: 'Неизвестная площадка' });
  const profileUrl = String(req.body.profileUrl || '').trim();
  const postUrl = String(req.body.postUrl || '').trim();
  const externalId = String(req.body.externalId || '').trim();
  const domains = { telegram: ['t.me', 'telegram.me'], instagram: ['instagram.com'], tiktok: ['tiktok.com'] }[platform];
  if ([profileUrl, postUrl].some((url) => {
    if (!url) return false;
    try { const parsed = new URL(url); return parsed.protocol !== 'https:' || !domains.some((domain) => parsed.hostname === domain || parsed.hostname.endsWith(`.${domain}`)); }
    catch { return true; }
  })) return res.status(400).json({ error: `Нужны HTTPS ссылки на ${platform}` });
  await pool.query('UPDATE social_config SET profile_url=$1,post_url=$2,external_id=$3 WHERE platform=$4', [profileUrl, postUrl, externalId, platform]);
  res.json({ ok: true });
}));
app.post('/api/admin/requests/:id/decision', route(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const decision = String(req.body.decision || '');
  const checks = req.body.checks || {};
  const note = String(req.body.note || '').trim().slice(0, 500);
  if (!['approved','rejected','revoked'].includes(decision)) return res.status(400).json({ error: 'Неверное решение' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query('SELECT * FROM social_requests WHERE id=$1 FOR UPDATE', [req.params.id]);
    const request = rows[0];
    if (!request) { await client.query('ROLLBACK'); return res.status(404).json({ error: 'Заявка не найдена' }); }
    if (decision === 'revoked' && request.status !== 'approved') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Отозвать можно только одобренную заявку' }); }
    if (decision !== 'revoked' && request.status !== 'pending') { await client.query('ROLLBACK'); return res.status(409).json({ error: 'Заявка уже рассмотрена' }); }
    const actions = request.platform === 'telegram' ? ['follow'] : ['follow','like','comment'];
    if (decision === 'approved' && actions.some((action) => checks[action] !== true)) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Подтвердите каждое требуемое действие' }); }
    const externalId = request.platform === 'telegram' ? request.external_id : String(req.body.externalId || request.external_id || '').trim() || null;
    if (decision === 'approved' && request.platform === 'telegram' && !externalId) { await client.query('ROLLBACK'); return res.status(400).json({ error: 'Нужен подтверждённый Telegram ID через бота' }); }
    for (const action of actions) {
      await client.query('INSERT INTO verification_checks(id,request_id,action,method,result,detail,checked_by) VALUES($1,$2,$3,\'manual\',$4,$5,$6)', [randomUUID(), request.id, action, checks[action] === true ? 'verified' : 'failed', note, admin.id]);
    }
    await client.query('UPDATE social_requests SET status=$1,external_id=$2,decided_at=now(),decided_by=$3,decision_note=$4 WHERE id=$5', [decision, externalId, admin.id, note, request.id]);
    await client.query('COMMIT');
    res.json({ ok: true });
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') return res.status(409).json({ error: 'Этот социальный профиль уже закреплён за другим аккаунтом' });
    throw error;
  } finally { client.release(); }
}));

async function checkTelegram(request) {
  if (!process.env.TELEGRAM_BOT_TOKEN) return { follow: ['unavailable','Нет токена бота'] };
  if (!request.external_id) return { follow: ['unavailable','Пользователь ещё не подтвердил Telegram ID через бота'] };
  const { rows } = await pool.query("SELECT external_id FROM social_config WHERE platform='telegram'");
  if (!rows[0]?.external_id) return { follow: ['unavailable','Не задан ID канала'] };
  const response = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getChatMember`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: rows[0].external_id, user_id: request.external_id }),
  });
  const data = await response.json();
  if (!data.ok) return { follow: ['error',data.description || 'Telegram API отклонил запрос'] };
  return { follow: [['creator','administrator','member'].includes(data.result.status) || (data.result.status === 'restricted' && data.result.is_member) ? 'verified' : 'failed', `Telegram: ${data.result.status}`] };
}
async function checkInstagram(request) {
  const result = { follow: ['unavailable','Нет официальной проверки подписки конкретного пользователя'], like: ['unavailable','Нет официальной проверки лайка конкретного пользователя'], comment: ['unavailable','Meta API не настроен'] };
  const { rows } = await pool.query("SELECT external_id FROM social_config WHERE platform='instagram'");
  if (!process.env.INSTAGRAM_ACCESS_TOKEN || !rows[0]?.external_id) return result;
  const graphVersion = /^v\d+\.\d+$/.test(process.env.META_GRAPH_VERSION || '') ? process.env.META_GRAPH_VERSION : 'v22.0';
  let url = `https://graph.facebook.com/${graphVersion}/${encodeURIComponent(rows[0].external_id)}/comments?fields=id,text,from{id,username}&limit=100&access_token=${encodeURIComponent(process.env.INSTAGRAM_ACCESS_TOKEN)}`;
  try {
    for (let page = 0; page < 10 && url; page++) {
      const response = await fetch(url);
      const data = await response.json();
      if (!response.ok || data.error) return { ...result, comment: ['error',data.error?.message || 'Ошибка Meta API'] };
      const match = (data.data || []).find((comment) => comment.text?.includes(request.code) && (!request.handle || comment.from?.username?.toLowerCase() === request.handle));
      if (match) {
        if (match.from?.id) await pool.query("UPDATE social_requests SET external_id=$1 WHERE id=$2 AND status='pending'", [String(match.from.id), request.id]);
        return { ...result, comment: ['verified',`Комментарий ${match.id} пользователя ${match.from?.username || ''}`] };
      }
      url = data.paging?.next || '';
    }
    if (url) return { ...result, comment: ['unavailable','Не все страницы комментариев проверены; нужен ручной просмотр'] };
    return { ...result, comment: ['failed','Комментарий с кодом не найден в проверенных страницах'] };
  } catch (error) { return { ...result, comment: ['error',String(error)] }; }
}
app.post('/api/admin/requests/:id/auto-check', route(async (req, res) => {
  const admin = await requireAdmin(req, res); if (!admin) return;
  const { rows } = await pool.query('SELECT * FROM social_requests WHERE id=$1', [req.params.id]);
  const request = rows[0];
  if (!request) return res.status(404).json({ error: 'Заявка не найдена' });
  const result = request.platform === 'telegram' ? await checkTelegram(request) : request.platform === 'instagram' ? await checkInstagram(request) : {
    follow: ['unavailable','Обычный TikTok API не предоставляет проверку подписки'],
    like: ['unavailable','Обычный TikTok API не предоставляет проверку лайка'],
    comment: ['unavailable','Обычный TikTok API не предоставляет проверку комментария автора'],
  };
  for (const [action, [status, detail]] of Object.entries(result)) {
    await pool.query('INSERT INTO verification_checks(id,request_id,action,method,result,detail,checked_by) VALUES($1,$2,$3,\'api\',$4,$5,$6)', [randomUUID(), request.id, action, status, detail, admin.id]);
  }
  res.json(result);
}));

async function pollTelegram() {
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  let offset = 0;
  while (true) {
    try {
      const response = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getUpdates`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offset, timeout: 25, allowed_updates: ['message'] }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.description);
      for (const update of data.result) {
        offset = Math.max(offset, update.update_id + 1);
        const code = update.message?.text?.match(/^\/start\s+([A-F0-9]{10})$/)?.[1];
        const from = update.message?.from;
        if (!code || !from || from.is_bot) continue;
        await pool.query("UPDATE social_requests SET external_id=$1,handle=$2 WHERE platform='telegram' AND code=$3 AND status='pending' AND created_at>now()-interval '7 days'", [String(from.id), from.username || '', code]);
      }
    } catch (error) { console.error('Telegram polling:', error.message); await new Promise((resolve) => setTimeout(resolve, 10000)); }
  }
}

app.use('/api', (_req, res) => res.status(404).json({ error: 'API endpoint not found' }));
app.use(express.static(join(root, 'dist')));
app.get('*', (_req, res) => res.sendFile(join(root, 'dist', 'index.html')));
app.use((error, _req, res, _next) => {
  console.error(error);
  res.status(500).json({ error: 'Внутренняя ошибка сервера' });
});

await pool.query(await readFile(join(root, 'server', 'schema.sql'), 'utf8'));
const adminLogin = process.env.ADMIN_LOGIN?.trim().toLowerCase();
const adminPassword = process.env.ADMIN_PASSWORD;
if (adminLogin && adminPassword) {
  if (adminPassword.length < 10) throw new Error('ADMIN_PASSWORD должен быть не короче 10 символов');
  await pool.query("INSERT INTO users(id,login,password_hash,role) VALUES($1,$2,$3,'admin') ON CONFLICT (login) DO UPDATE SET role='admin'", [randomUUID(), adminLogin, passwordHash(adminPassword)]);
}
app.listen(port, process.env.HOST || '127.0.0.1', () => console.log(`ShiGeCi API on http://127.0.0.1:${port}`));
pollTelegram();
