// Aditya: API client — sandbox conversion: no accounts, tokens or company header any more. `file` sends a
// File/Blob as the raw body (uploads); `as: 'blob'` returns the response as a Blob (Excel files).
export async function api(path, options = {}) {
  const { method = 'GET', body, file, as } = options;
  const headers = { 'Content-Type': file ? 'application/octet-stream' : 'application/json' };
  const res = await fetch(`/api/v1${path}`, { method, headers, body: file ?? (body && JSON.stringify(body)) });
  if (res.ok && as === 'blob') return res.blob();
  const data = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `Request failed (${res.status})`), { status: res.status, data });
  return data;
}
