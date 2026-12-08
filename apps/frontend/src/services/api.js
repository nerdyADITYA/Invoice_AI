// Aditya: API client. The access token lives only in memory (not localStorage) to limit XSS exposure;
// the httpOnly refresh cookie restores it after reload, and a 401 triggers one silent refresh.
let accessToken = null;
let companyId = localStorage.getItem('companyId');
let refreshing = null;

export const getCompanyId = () => companyId;
export function setCompanyId(id) {
  companyId = id;
  if (id) localStorage.setItem('companyId', id);
  else localStorage.removeItem('companyId');
}

// Shared promise so parallel 401s (and React StrictMode double effects) trigger a single refresh.
export function refreshSession() {
  refreshing ??= fetch('/api/v1/auth/refresh', { method: 'POST' })
    .then(async (res) => {
      accessToken = res.ok ? (await res.json()).accessToken : null;
      return res.ok;
    })
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

export async function api(path, { method = 'GET', body } = {}, retry = true) {
  const headers = { 'Content-Type': 'application/json' };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (companyId) headers['X-Company-Id'] = companyId;
  const res = await fetch(`/api/v1${path}`, { method, headers, body: body && JSON.stringify(body) });
  if (res.status === 401 && retry && (await refreshSession())) return api(path, { method, body }, false);
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `Request failed (${res.status})`), { status: res.status, data });
  return data;
}

export async function login(email, password) {
  accessToken = (await api('/auth/login', { method: 'POST', body: { email, password } }, false)).accessToken;
}

export async function logout() {
  await api('/auth/logout', { method: 'POST' }, false).catch(() => {});
  accessToken = null;
}
