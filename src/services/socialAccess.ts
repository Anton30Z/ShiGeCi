export type Platform = 'telegram' | 'instagram' | 'tiktok';
export type RequestStatus = 'pending' | 'approved' | 'rejected' | 'revoked';

export interface SocialConfig {
  platform: Platform;
  profileUrl: string;
  postUrl: string;
  externalId: string;
  botUsername?: string;
}

export interface SocialRequest {
  id: string;
  platform: Platform;
  handle: string;
  commentUrl: string;
  code: string;
  externalId: string | null;
  status: RequestStatus;
  createdAt: string;
  decidedAt: string | null;
  decisionNote: string;
  login?: string;
}

export interface AccountState {
  user: { id: string; login: string; role: 'user' | 'admin' } | null;
  freeLimit: number;
  unlockedIds?: string[];
  access?: { platforms: Platform[]; full: boolean; bonus: boolean };
  requests?: SocialRequest[];
}

export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Ошибка ${response.status}`);
  return result as T;
}
