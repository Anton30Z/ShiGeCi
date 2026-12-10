import { useEffect, useState } from 'react';
import { Instagram, Music2, Send, X } from 'lucide-react';
import { api, type AccountState, type Platform, type SocialConfig, type SocialRequest } from '../services/socialAccess';

const platforms: Platform[] = ['telegram', 'instagram', 'tiktok'];
const names: Record<Platform, string> = { telegram: 'Telegram', instagram: 'Instagram', tiktok: 'TikTok' };
const statusNames = { pending: 'Ожидает проверки', approved: 'Подтверждено', rejected: 'Отклонено', revoked: 'Доступ отозван' };
const actionNames = { follow: 'Подписка', like: 'Лайк', comment: 'Комментарий' };

function Icon({ platform }: { platform: Platform }) {
  return platform === 'telegram' ? <Send className="h-5 w-5" /> : platform === 'instagram' ? <Instagram className="h-5 w-5" /> : <Music2 className="h-5 w-5" />;
}

interface Props {
  state: AccountState;
  onRefresh: () => Promise<void>;
  onClose: () => void;
  onOpenBonus: () => void;
}

export function AccountPanel({ state, onRefresh, onClose, onOpenBonus }: Props) {
  const [config, setConfig] = useState<SocialConfig[]>([]);
  const [adminRequests, setAdminRequests] = useState<SocialRequest[]>([]);
  const [form, setForm] = useState({ login: '', password: '' });
  const [registration, setRegistration] = useState(false);
  const [platform, setPlatform] = useState<Platform>('telegram');
  const [handle, setHandle] = useState('');
  const [commentUrl, setCommentUrl] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [checks, setChecks] = useState<Record<string, Record<string, boolean>>>({});
  const [autoResults, setAutoResults] = useState<Record<string, Record<string, [string, string]>>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [externalIds, setExternalIds] = useState<Record<string, string>>({});
  const [history, setHistory] = useState<Record<string, Array<{ action: string; method: string; result: string; detail: string; checkedAt: string }>>>({});
  const [passwords, setPasswords] = useState({ oldPassword: '', newPassword: '' });

  const load = async () => {
    const [nextConfig, nextRequests] = await Promise.all([
      api<SocialConfig[]>('/social/config'),
      state.user?.role === 'admin' ? api<SocialRequest[]>('/admin/requests') : Promise.resolve([]),
    ]);
    setConfig(nextConfig);
    setAdminRequests(nextRequests);
  };
  useEffect(() => { load().catch((err) => setError(err.message)); }, [state.user?.id, state.user?.role]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true); setError(''); setMessage('');
    try { await fn(); } catch (err) { setError(err instanceof Error ? err.message : 'Ошибка'); }
    finally { setBusy(false); }
  };
  const auth = () => act(async () => {
    await api(registration ? '/auth/register' : '/auth/login', 'POST', form);
    setForm({ login: '', password: '' });
    await onRefresh();
  });
  const submit = () => act(async () => {
    await api('/social/requests', 'POST', { platform, handle, commentUrl });
    setHandle(''); setCommentUrl('');
    setMessage('Заявка отправлена. Код для комментария показан ниже.');
    await onRefresh();
  });
  const decide = (request: SocialRequest, decision: 'approved' | 'rejected' | 'revoked') => act(async () => {
    await api(`/admin/requests/${request.id}/decision`, 'POST', {
      decision,
      checks: checks[request.id] || {},
      note: notes[request.id] || '',
      externalId: externalIds[request.id] || request.externalId || '',
    });
    await Promise.all([onRefresh(), load()]);
    setMessage('Решение сохранено');
  });
  const checkAutomatically = (request: SocialRequest) => act(async () => {
    const result = await api<Record<string, [string, string]>>(`/admin/requests/${request.id}/auto-check`, 'POST');
    setAutoResults((prev) => ({ ...prev, [request.id]: result }));
    setMessage('Пробная проверка завершена. Доступ не изменён.');
  });
  const loadHistory = (request: SocialRequest) => act(async () => {
    const result = await api<Array<{ action: string; method: string; result: string; detail: string; checkedAt: string }>>(`/admin/checks/${request.id}`);
    setHistory((prev) => ({ ...prev, [request.id]: result }));
  });
  const updateConfig = (entry: SocialConfig, externalId: string) => act(async () => {
    await api(`/admin/config/${entry.platform}`, 'PUT', { ...entry, externalId });
    await load();
    setMessage('Ссылки сохранены');
  });

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-950/70 p-3 sm:p-6" role="dialog" aria-modal="true" aria-label="Личный кабинет">
      <div className="mx-auto max-w-3xl rounded-3xl bg-white p-5 shadow-2xl dark:bg-slate-900 sm:p-8">
        <div className="mb-6 flex items-start justify-between gap-4">
          <div><h2 className="text-2xl font-bold text-slate-900 dark:text-white">Личный кабинет</h2><p className="text-sm text-slate-500 dark:text-slate-400">30 новых слов бесплатно, повторения без ограничения</p></div>
          <button type="button" onClick={onClose} aria-label="Закрыть" className="rounded-xl p-2 hover:bg-slate-100 dark:hover:bg-slate-800"><X /></button>
        </div>
        {error && <p role="alert" className="mb-4 rounded-xl bg-red-100 p-3 text-sm text-red-800">{error}</p>}
        {message && <p className="mb-4 rounded-xl bg-emerald-100 p-3 text-sm text-emerald-800">{message}</p>}
        {!state.user ? (
          <div className="space-y-4">
            <p className="text-sm text-slate-600 dark:text-slate-300">Создайте аккаунт, чтобы открыть первые 30 слов и сохранить доступ на сервере.</p>
            <input aria-label="Логин" autoComplete="username" className="w-full rounded-xl border p-3 dark:bg-slate-800" placeholder="Логин" value={form.login} onChange={(e) => setForm({ ...form, login: e.target.value })} />
            <input aria-label="Пароль" autoComplete={registration ? 'new-password' : 'current-password'} type="password" className="w-full rounded-xl border p-3 dark:bg-slate-800" placeholder="Пароль" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            <button disabled={busy} onClick={auth} className="rounded-xl bg-teal-600 px-5 py-3 font-semibold text-white disabled:opacity-50">{registration ? 'Зарегистрироваться' : 'Войти'}</button>
            <button onClick={() => setRegistration(!registration)} className="ml-3 text-sm text-teal-700 dark:text-teal-300">{registration ? 'Уже есть аккаунт' : 'Создать аккаунт'}</button>
          </div>
        ) : (
          <div className="space-y-7 text-slate-800 dark:text-slate-100">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-slate-50 p-4 dark:bg-slate-800">
              <div><strong>{state.user.login}</strong><p className="text-sm">Открыто слов: {state.unlockedIds?.length || 0} · {state.access?.full ? 'Полный доступ' : `Бесплатно до ${state.freeLimit}`}{state.access?.bonus ? ' · Бонус за все три площадки' : ''}</p></div>
              <button disabled={busy} onClick={() => act(async () => { await api('/auth/logout', 'POST'); await onRefresh(); })} className="rounded-xl border px-3 py-2 text-sm">Выйти</button>
            </div>
            {state.access?.bonus && <div className="rounded-2xl bg-amber-50 p-4 dark:bg-amber-950/30"><strong>Бонус за три подписки</strong><p className="my-2 text-sm">Подборка «Путешествие»: слова о дороге, транспорте и поездках.</p><button onClick={onOpenBonus} className="rounded-xl bg-amber-600 px-4 py-2 text-sm font-semibold text-white">Начать подборку</button></div>}
            <div>
              <h3 className="mb-2 text-lg font-semibold">Подписки</h3>
              <p className="mb-4 text-sm text-slate-600 dark:text-slate-300">Для полного доступа нужны Telegram и Instagram или TikTok. На второй площадке подпишитесь, поставьте лайк и оставьте комментарий под указанным постом. Все три дают бонус внутри ShiGeCi.</p>
              <div className="grid gap-3 sm:grid-cols-3">
                {platforms.map((name) => {
                  const latest = state.requests?.find((request) => request.platform === name);
                  const item = config.find((entry) => entry.platform === name);
                  return <div key={name} className="rounded-2xl border p-4 dark:border-slate-700">
                    <div className="mb-2 flex items-center gap-2 font-semibold"><Icon platform={name} />{names[name]}</div>
                    <p className="text-sm">{latest ? statusNames[latest.status] : 'Не подтверждено'}</p>
                    {item?.profileUrl && <a href={item.profileUrl} target="_blank" rel="noreferrer" className="mt-2 block text-sm text-teal-700 underline dark:text-teal-300">Открыть страницу</a>}
                    {item?.postUrl && <a href={item.postUrl} target="_blank" rel="noreferrer" className="block text-sm text-teal-700 underline dark:text-teal-300">Открыть пост</a>}
                    {!item?.profileUrl && <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">Ссылка появится позже</p>}
                    {latest?.status === 'pending' && <div className="mt-2 break-all text-xs">Код: <strong>{latest.code}</strong>{name === 'telegram' ? <>{item?.botUsername ? <a className="block text-teal-700 underline dark:text-teal-300" target="_blank" rel="noreferrer" href={`https://t.me/${item.botUsername}?start=${latest.code}`}>Подтвердить Telegram через бота</a> : <p>Откройте бота и отправьте /start {latest.code}</p>}{latest.externalId && <p>Telegram ID подтверждён ботом</p>}</> : <p>Вставьте код в комментарий к посту.</p>}</div>}
                    {latest?.decisionNote && <p className="mt-2 text-xs">{latest.decisionNote}</p>}
                  </div>;
                })}
              </div>
            </div>
            <div className="rounded-2xl border p-4 dark:border-slate-700">
              <h3 className="mb-3 font-semibold">Отправить заявку</h3>
              <select aria-label="Площадка" value={platform} onChange={(e) => setPlatform(e.target.value as Platform)} className="mb-3 w-full rounded-xl border p-3 dark:bg-slate-800">{platforms.map((name) => <option key={name} value={name}>{names[name]}</option>)}</select>
              {platform !== 'telegram' && <><input aria-label="Имя профиля" value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="Имя профиля без @" className="mb-3 w-full rounded-xl border p-3 dark:bg-slate-800" /><input aria-label="Ссылка на комментарий" value={commentUrl} onChange={(e) => setCommentUrl(e.target.value)} placeholder="Ссылка на комментарий, если доступна" className="mb-3 w-full rounded-xl border p-3 dark:bg-slate-800" /></>}
              <button disabled={busy || state.requests?.some((request) => request.platform === platform && ['pending','approved'].includes(request.status)) || !config.find((entry) => entry.platform === platform)?.profileUrl || (platform === 'telegram' && !config.find((entry) => entry.platform === 'telegram')?.botUsername)} onClick={submit} className="rounded-xl bg-teal-600 px-4 py-2 font-semibold text-white disabled:opacity-50">Создать заявку</button>
            </div>
            <div className="rounded-2xl border p-4 dark:border-slate-700"><h3 className="mb-3 font-semibold">Сменить пароль</h3><input type="password" autoComplete="current-password" placeholder="Текущий пароль" value={passwords.oldPassword} onChange={(e) => setPasswords({ ...passwords, oldPassword: e.target.value })} className="mb-2 w-full rounded-xl border p-2 text-sm dark:bg-slate-800" /><input type="password" autoComplete="new-password" placeholder="Новый пароль, минимум 10 символов" value={passwords.newPassword} onChange={(e) => setPasswords({ ...passwords, newPassword: e.target.value })} className="mb-2 w-full rounded-xl border p-2 text-sm dark:bg-slate-800" /><button disabled={busy || !passwords.oldPassword || !passwords.newPassword} onClick={() => act(async () => { await api('/auth/password', 'POST', passwords); setPasswords({ oldPassword: '', newPassword: '' }); setMessage('Пароль обновлён'); })} className="rounded-xl border px-3 py-2 text-sm disabled:opacity-50">Сохранить пароль</button></div>
            {state.user.role === 'admin' && <div className="space-y-5 border-t pt-6 dark:border-slate-700">
              <h3 className="text-xl font-bold">Администрирование</h3>
              <p className="text-sm">Автоматическая проверка — только диагностика. Решение о доступе принимается отдельно.</p>
              {config.map((entry) => <AdminConfig key={entry.platform} entry={entry} busy={busy} onSave={updateConfig} />)}
              <div className="space-y-4">{adminRequests.map((request) => <div key={request.id} className="rounded-2xl border p-4 dark:border-slate-700">
                <div className="font-semibold">{names[request.platform]} · {request.login} · {statusNames[request.status]}</div>
                <div className="mt-1 break-all text-sm">Профиль: {request.handle || 'через бота'} · Код: {request.code} · ID: {request.externalId || 'нет'}</div>
                {request.commentUrl && <a href={request.commentUrl} target="_blank" rel="noreferrer" className="text-sm text-teal-700 underline dark:text-teal-300">Комментарий</a>}
                <div className="mt-3 flex flex-wrap gap-3">{(request.platform === 'telegram' ? ['follow'] : ['follow','like','comment']).map((action) => <label key={action} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={!!checks[request.id]?.[action]} onChange={(e) => setChecks((prev) => ({ ...prev, [request.id]: { ...prev[request.id], [action]: e.target.checked } }))} />{actionNames[action as keyof typeof actionNames]}</label>)}</div>
                {request.platform !== 'telegram' && <input value={externalIds[request.id] || ''} onChange={(e) => setExternalIds((prev) => ({ ...prev, [request.id]: e.target.value }))} placeholder="Внешний ID профиля, если доступен" className="mt-3 w-full rounded-xl border p-2 text-sm dark:bg-slate-800" />}
                <input value={notes[request.id] || ''} onChange={(e) => setNotes((prev) => ({ ...prev, [request.id]: e.target.value }))} placeholder="Причина решения" className="mt-3 w-full rounded-xl border p-2 text-sm dark:bg-slate-800" />
                <div className="mt-3 flex flex-wrap gap-2"><button disabled={busy} onClick={() => checkAutomatically(request)} className="rounded-xl border px-3 py-2 text-sm">Проверить автоматически</button><button disabled={busy} onClick={() => loadHistory(request)} className="rounded-xl border px-3 py-2 text-sm">История проверок</button>{request.status === 'pending' && <><button disabled={busy} onClick={() => decide(request, 'approved')} className="rounded-xl bg-emerald-600 px-3 py-2 text-sm text-white">Подтвердить</button><button disabled={busy} onClick={() => decide(request, 'rejected')} className="rounded-xl bg-rose-600 px-3 py-2 text-sm text-white">Отклонить</button></>}{request.status === 'approved' && <button disabled={busy} onClick={() => decide(request, 'revoked')} className="rounded-xl border px-3 py-2 text-sm">Отозвать</button>}</div>
                {autoResults[request.id] && <div className="mt-3 space-y-1 rounded-xl bg-slate-100 p-3 text-sm dark:bg-slate-800">{Object.entries(autoResults[request.id]).map(([action, [result, detail]]) => <p key={action}>{actionNames[action as keyof typeof actionNames]}: <strong>{result}</strong> — {detail}</p>)}</div>}
                {history[request.id] && <div className="mt-3 space-y-1 rounded-xl bg-slate-100 p-3 text-xs dark:bg-slate-800">{history[request.id].map((check, i) => <p key={i}>{new Date(check.checkedAt).toLocaleString('ru-RU')} · {actionNames[check.action as keyof typeof actionNames]} · {check.method} · {check.result} · {check.detail}</p>)}</div>}
              </div>)}</div>
            </div>}
          </div>
        )}
      </div>
    </div>
  );
}

function AdminConfig({ entry, busy, onSave }: { entry: SocialConfig; busy: boolean; onSave: (entry: SocialConfig, externalId: string) => void }) {
  const [draft, setDraft] = useState(entry);
  useEffect(() => setDraft(entry), [entry]);
  return <div className="rounded-2xl border p-4 dark:border-slate-700">
    <h4 className="mb-2 font-semibold">{names[entry.platform]}</h4>
    <input value={draft.profileUrl} onChange={(e) => setDraft({ ...draft, profileUrl: e.target.value })} placeholder="https://... страница или канал" className="mb-2 w-full rounded-xl border p-2 text-sm dark:bg-slate-800" />
    {entry.platform !== 'telegram' && <input value={draft.postUrl} onChange={(e) => setDraft({ ...draft, postUrl: e.target.value })} placeholder="https://... пост для лайка и комментария" className="mb-2 w-full rounded-xl border p-2 text-sm dark:bg-slate-800" />}
    <input value={draft.externalId || ''} onChange={(e) => setDraft({ ...draft, externalId: e.target.value })} placeholder={entry.platform === 'telegram' ? 'ID канала для бота' : 'ID поста для API (если есть)'} className="mb-2 w-full rounded-xl border p-2 text-sm dark:bg-slate-800" />
    <button disabled={busy} onClick={() => onSave(draft, draft.externalId)} className="rounded-xl bg-teal-600 px-3 py-2 text-sm text-white">Сохранить</button>
  </div>;
}
