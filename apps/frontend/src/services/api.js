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

// Aditya: `file` sends a File/Blob as the raw body (uploads and imports; the name goes URL-encoded in
// X-File-Name); `as: 'blob'` returns the response as a Blob (original documents).
export async function api(path, options = {}, retry = true) {
  const { method = 'GET', body, file, as } = options;
  const headers = { 'Content-Type': file ? 'application/octet-stream' : 'application/json' };
  if (file?.name) headers['X-File-Name'] = encodeURIComponent(file.name);
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (companyId) headers['X-Company-Id'] = companyId;
  const res = await fetch(`/api/v1${path}`, { method, headers, body: file ?? (body && JSON.stringify(body)) });
  if (res.status === 401 && retry && (await refreshSession())) return api(path, options, false);
  if (res.ok && as === 'blob') return res.blob();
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
