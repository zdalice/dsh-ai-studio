// 回归：确认插件重新加载后仍然工作，并验证新增的 all=1 语义
const BASE = process.argv[2] ?? 'http://127.0.0.1:53825';

const results = [];
const check = (name, pass, detail = '') => {
  results.push({ name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json;
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined }
  return { status: res.status, json, text };
}

// 模型 all=1 语义
await api('POST', '/ai-studio/models', {
  code: 'probe-disabled', displayName: '停用探针', moduleCode: 'copy', kind: 'text', enabled: false,
});
const enabledOnly = await api('GET', '/ai-studio/models?module=copy');
const withAll = await api('GET', '/ai-studio/models?module=copy&all=1');
check('默认只返回启用中的模型', !(enabledOnly.json?.items ?? []).some((m) => m.code === 'probe-disabled'),
  `默认 ${enabledOnly.json?.items?.length} 个`);
check('all=1 能返回停用的模型', (withAll.json?.items ?? []).some((m) => m.code === 'probe-disabled'),
  `all=1 ${withAll.json?.items?.length} 个`);
await api('DELETE', '/ai-studio/models/probe-disabled');

// 渠道 CRUD 与密钥语义
const created = await api('POST', '/ai-studio/channels', {
  name: '回归渠道', protocol: 'openai', baseUrl: 'https://example.invalid/v1', models: ['a/b'], enabled: true,
});
check('创建渠道成功', created.json?.ok === true, JSON.stringify(created.json));
const cid = created.json?.channelId;

const listed = (await api('GET', '/ai-studio/channels')).json?.items ?? [];
const ch = listed.find((c) => c.id === cid);
check('渠道字段完整（含 mapping，避免编辑清零）', Boolean(ch) && 'mapping' in ch && Array.isArray(ch.models), JSON.stringify(ch));
check('模型名含斜杠能原样保存', ch?.models?.includes('a/b'), JSON.stringify(ch?.models));

// 编辑时不传 apiKey，不应清空/报错
const patched = await api('POST', '/ai-studio/channels', { id: cid, name: '回归渠道改名', baseUrl: 'https://example.invalid/v1', models: ['a/b'] });
check('不带 apiKey 的编辑成功', patched.json?.ok === true, JSON.stringify(patched.json));
const after = ((await api('GET', '/ai-studio/channels')).json?.items ?? []).find((c) => c.id === cid);
check('编辑后 mapping 未被清空', after && 'mapping' in after, JSON.stringify(after?.mapping));
check('编辑后名称已更新', after?.name === '回归渠道改名', after?.name);

const del = await api('DELETE', `/ai-studio/channels/${cid}`);
check('删除渠道成功', del.json?.ok === true, JSON.stringify(del.json));

// mock 渠道与既有产物仍在
const finalChannels = (await api('GET', '/ai-studio/channels')).json?.items ?? [];
check('MOCK 自测渠道保留', finalChannels.some((c) => c.protocol === 'mock'), finalChannels.map((c) => c.name).join(', '));
const works = await api('GET', '/ai-studio/works');
check('作品库仍有产物', (works.json?.items ?? []).length > 0, `${works.json?.items?.length} 件`);

const st = await api('GET', '/ai-studio/status');
check('状态接口正常', st.json?.ok === true, JSON.stringify(st.json));

const failed = results.filter((r) => !r.pass);
console.log(`\n===== 合计 ${results.length} 项，通过 ${results.length - failed.length}，失败 ${failed.length} =====`);
if (failed.length) process.exit(1);
