const BASE = 'http://127.0.0.1:3210';
const login = await (await fetch(`${BASE}/api/auth/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'admin12345' }),
})).json();
const token = login.token ?? login.accessToken;
const H = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

const list = await (await fetch(`${BASE}/api/admin/channels`, { headers: H })).json();
const ch = list.items.find((c) => c.protocol === 'mock');
console.log('channel:', ch?.id, ch?.protocol, ch?.baseUrl);

const res = await fetch(`${BASE}/api/admin/channels/${ch.id}/test`, { method: 'POST', headers: H });
console.log('HTTP', res.status, res.headers.get('content-type'));
console.log('body:', await res.text());
