// 驱动一个**已由 PowerShell 启动并常驻**的 Chrome（CDP 客户端）。
// Chrome 由外部进程持有，本脚本只连接，避免 Node 派生子进程触发沙箱内存上限。
//
// 用法：node cdp-login.mjs <port> <outDir> <cmd> [args...]
//   status                          打印当前页面状态
//   goto <url>                      跳转并等待
//   fill <user> <pass>              填写账号密码，并截取图形验证码
//   submit <captcha>                填验证码 + 勾选协议 + 点击登录
//   menu                            抓取侧边栏菜单树（登录后用）
//   text                            打印当前页面可见文字
//   shot [name]                     整页截图
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.argv[2]);
const outDir = process.argv[3] || '.';
const cmd = process.argv[4] || 'status';
const rest = process.argv.slice(5);
if (!PORT) { console.error('usage: cdp-login.mjs <port> <outDir> <cmd> [args]'); process.exit(2); }
fs.mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = async (p) => (await fetch(`http://127.0.0.1:${PORT}${p}`)).json();

let target = null;
for (let i = 0; i < 40; i++) {
  try {
    const list = await getJson('/json/list');
    target = list.find((t) => t.type === 'page');
    if (target) break;
  } catch { /* 还没起来 */ }
  await sleep(250);
}
if (!target) { console.error('FATAL: 端口 ' + PORT + ' 上找不到页面目标'); process.exit(1); }

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });

let seq = 0;
const pending = new Map();
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) {
    const { res, rej } = pending.get(m.id);
    pending.delete(m.id);
    m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
  }
});
const send = (method, params = {}) => new Promise((res, rej) => {
  const id = ++seq;
  pending.set(id, { res, rej });
  ws.send(JSON.stringify({ id, method, params }));
});
const evaluate = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' :: ' + (r.exceptionDetails.exception?.description || ''));
  return r.result ? r.result.value : undefined;
};
const shotFull = async (name) => {
  const s = await send('Page.captureScreenshot', { format: 'png' });
  const p = path.join(outDir, name);
  fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
  return p;
};
const shotClip = async (name, clip) => {
  const s = await send('Page.captureScreenshot', {
    format: 'png',
    clip: { x: clip.x, y: clip.y, width: clip.width, height: clip.height, scale: Number(process.env.CLIP_SCALE || 4) },
  });
  const p = path.join(outDir, name);
  fs.writeFileSync(p, Buffer.from(s.data, 'base64'));
  return p;
};

await send('Page.enable');
await send('Runtime.enable');

const pageState = () => evaluate(`JSON.stringify({
  href: location.href,
  title: document.title,
  text: (document.body.innerText || '').replace(/\\n{2,}/g, '\\n').slice(0, 15000),
  inputs: [...document.querySelectorAll('input')].map((i, idx) => ({ idx, t: i.type, ph: i.placeholder, val: i.value })),
  buttons: [...document.querySelectorAll('button')].map(b => (b.innerText || '').trim()).filter(Boolean)
})`);

switch (cmd) {
  case 'status': {
    const st = JSON.parse(await pageState());
    console.log('HREF  ' + st.href);
    console.log('TITLE ' + st.title);
    console.log('INPUTS ' + JSON.stringify(st.inputs));
    console.log('BUTTONS ' + JSON.stringify(st.buttons));
    console.log('TEXT\n' + st.text.slice(0, 1500));
    break;
  }

  case 'goto': {
    await send('Page.navigate', { url: rest[0] });
    await sleep(Number(rest[1] || 8000));
    const st = JSON.parse(await pageState());
    console.log('HREF  ' + st.href);
    console.log('TITLE ' + st.title);
    console.log('TEXT\n' + st.text.slice(0, 2500));
    console.log('SHOT  ' + (await shotFull('goto.png')));
    break;
  }

  case 'fill': {
    const [user, pass] = rest;
    // 先点一下验证码图片刷新，保证拿到的是全新的验证码（旧的可能已随上次提交失效）
    await evaluate(`(() => {
      const imgs = [...document.querySelectorAll('img')];
      const cap = imgs.find(i => { const r = i.getBoundingClientRect(); return r.width >= 60 && r.width <= 220 && r.height >= 24 && r.height <= 90; });
      if (cap) cap.click();
      return true;
    })()`);
    await sleep(1800);

    const r = await evaluate(`(() => {
      const setVal = (el, v) => {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.dispatchEvent(new Event('blur', { bubbles: true }));
      };
      const inputs = [...document.querySelectorAll('input')];
      const userEl = inputs.find(i => (i.placeholder || '').includes('账号')) || inputs[0];
      const passEl = inputs.find(i => i.type === 'password') || inputs[1];
      if (!userEl) return JSON.stringify({ ok: false, why: '找不到账号输入框', count: inputs.length });
      setVal(userEl, ${JSON.stringify(user)});
      if (passEl) setVal(passEl, ${JSON.stringify(pass)});
      // 找出可能的图形验证码图片：尺寸较小的 img
      const imgs = [...document.querySelectorAll('img')].map(i => {
        const r = i.getBoundingClientRect();
        return { src: (i.src || '').slice(0, 120), x: r.x, y: r.y, w: r.width, h: r.height, visible: r.width > 0 && r.height > 0 };
      }).filter(i => i.visible);
      const captcha = imgs.find(i => i.w >= 60 && i.w <= 220 && i.h >= 24 && i.h <= 90);
      return JSON.stringify({
        ok: true,
        userFilled: userEl.value.length,
        passFilled: passEl ? passEl.value.length : 0,
        imgs,
        captcha: captcha ? { x: Math.floor(captcha.x), y: Math.floor(captcha.y), width: Math.ceil(captcha.w), height: Math.ceil(captcha.h), src: captcha.src } : null,
      });
    })()`);
    const info = JSON.parse(r);
    console.log('FILL ' + JSON.stringify({ ok: info.ok, userFilled: info.userFilled, passFilled: info.passFilled, why: info.why }));
    console.log('IMGS ' + JSON.stringify(info.imgs));
    console.log('CAPTCHA ' + JSON.stringify(info.captcha));
    console.log('SHOT  ' + (await shotFull('login-filled.png')));
    if (info.captcha) {
      console.log('CAPTCHA_PNG ' + (await shotClip('captcha.png', info.captcha)));
    }
    break;
  }

  case 'submit': {
    const captcha = rest[0];
    const r = await evaluate(`(() => {
      const setVal = (el, v) => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
        setter.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      };
      const inputs = [...document.querySelectorAll('input')];
      const capEl = inputs.find(i => (i.placeholder || '').includes('验证码'));
      if (!capEl) return JSON.stringify({ ok: false, why: '找不到验证码输入框' });
      setVal(capEl, ${JSON.stringify(captcha)});
      const cb = document.querySelector('input[type=checkbox]');
      let checked = null;
      if (cb) { if (!cb.checked) cb.click(); checked = cb.checked; }
      const btn = [...document.querySelectorAll('button')].find(b => (b.innerText || '').trim() === '登录');
      if (!btn) return JSON.stringify({ ok: false, why: '找不到登录按钮', checked });
      btn.click();
      return JSON.stringify({ ok: true, checked, capLen: capEl.value.length });
    })()`);
    console.log('SUBMIT ' + r);

    // 轮询抓取界面提示（Element UI 的 toast 只显示几秒，必须在点击后立刻轮询）
    const seen = new Set();
    for (let i = 0; i < 24; i++) {
      const msgs = await evaluate(`JSON.stringify(
        [...document.querySelectorAll('.el-message, .el-notification, .el-form-item__error, .el-message__content')]
          .map(e => (e.innerText || '').trim()).filter(Boolean)
      )`);
      for (const m of JSON.parse(msgs || '[]')) seen.add(m);
      if ([...seen].some((m) => /成功|欢迎|失败|错误|不正确|验证码/.test(m)) && i > 4) break;
      await sleep(400);
    }
    console.log('MESSAGES ' + JSON.stringify([...seen]));

    const st = JSON.parse(await pageState());
    console.log('HREF  ' + st.href);
    console.log('TITLE ' + st.title);
    console.log('TEXT\n' + st.text.slice(0, 2000));
    console.log('SHOT  ' + (await shotFull('after-login.png')));
    break;
  }

  case 'menu': {
    const r = await evaluate(`(() => {
      const pick = (sel) => [...document.querySelectorAll(sel)].map(e => (e.innerText || '').trim()).filter(Boolean);
      const links = [...document.querySelectorAll('a[href]')].map(a => ({ t: (a.innerText || '').trim(), h: a.getAttribute('href') })).filter(x => x.t);
      return JSON.stringify({
        href: location.href,
        menuItems: pick('.el-menu-item'),
        submenus: pick('.el-submenu__title, .el-sub-menu__title'),
        allMenuText: pick('.el-menu'),
        links: links.slice(0, 120),
        text: (document.body.innerText || '').slice(0, 4000),
      });
    })()`);
    const m = JSON.parse(r);
    console.log('HREF ' + m.href);
    console.log('MENU_ITEMS ' + JSON.stringify(m.menuItems));
    console.log('SUBMENUS ' + JSON.stringify(m.submenus));
    console.log('LINKS ' + JSON.stringify(m.links));
    console.log('ALL_MENU_TEXT\n' + (m.allMenuText || []).join('\n'));
    console.log('TEXT\n' + m.text.slice(0, 3000));
    console.log('SHOT ' + (await shotFull('menu.png')));
    break;
  }

  case 'click': {
    const label = rest[0];
    const wait = Number(rest[1] || 6000);
    const r = await evaluate(`(() => {
      const want = ${JSON.stringify(label)};
      const cands = [...document.querySelectorAll('button, a, .el-button, li, div, span')]
        .filter(e => (e.innerText || '').trim() === want && e.getBoundingClientRect().width > 0);
      if (!cands.length) {
        const loose = [...document.querySelectorAll('button, a, .el-button')]
          .filter(e => (e.innerText || '').includes(want) && e.getBoundingClientRect().width > 0);
        if (!loose.length) return JSON.stringify({ ok: false, why: '找不到可点击元素', want });
        loose[0].click();
        return JSON.stringify({ ok: true, matched: (loose[0].innerText || '').trim(), loose: true });
      }
      // 取最内层（嵌套最深）的那个，避免点到外层容器
      const el = cands[cands.length - 1];
      el.click();
      return JSON.stringify({ ok: true, matched: (el.innerText || '').trim(), tag: el.tagName });
    })()`);
    console.log('CLICK ' + r);
    await sleep(wait);
    const st = JSON.parse(await pageState());
    console.log('HREF  ' + st.href);
    console.log('TITLE ' + st.title);
    console.log('TEXT\n' + st.text.slice(0, 2500));
    console.log('SHOT  ' + (await shotFull('after-click.png')));
    break;
  }

  case 'eval': {
    const expr = rest.join(' ');
    const r = await evaluate(expr);
    console.log('EVAL ' + r);
    break;
  }

  case 'shot': {
    console.log('SHOT  ' + (await shotFull(rest[0] || 'page.png')));
    const st = JSON.parse(await pageState());
    console.log('HREF  ' + st.href);
    break;
  }

  case 'find': {
    const needle = rest[0];
    const r = await evaluate(`(() => {
      const want = ${JSON.stringify(needle)};
      const hits = [...document.querySelectorAll('*')]
        .filter(e => e.children.length === 0 && (e.innerText || '').includes(want))
        .map(e => {
          const r = e.getBoundingClientRect();
          const clickable = e.closest('a,button,[class*=card],[class*=item],[class*=nav],[class*=menu]');
          return {
            tag: e.tagName, cls: (e.className || '').toString().slice(0, 90),
            txt: (e.innerText || '').trim().slice(0, 40),
            x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
            parentCls: clickable ? (clickable.className || '').toString().slice(0, 90) : null,
            parentTag: clickable ? clickable.tagName : null,
          };
        })
        .filter(h => h.w > 0 && h.h > 0);
      // 覆盖层检测
      const overlays = [...document.querySelectorAll('*')].filter(e => {
        const s = getComputedStyle(e);
        const r = e.getBoundingClientRect();
        return (s.position === 'fixed' || s.position === 'absolute') && r.width > 300 && r.height > 300 && s.display !== 'none' && s.visibility !== 'hidden' && Number(s.zIndex || 0) > 100;
      }).map(e => ({ cls: (e.className || '').toString().slice(0, 90), z: getComputedStyle(e).zIndex, w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height) }));
      return JSON.stringify({ hits: hits.slice(0, 25), overlays: overlays.slice(0, 8) });
    })()`);
    const f = JSON.parse(r);
    console.log('HITS');
    for (const h of f.hits) console.log('  ' + JSON.stringify(h));
    console.log('OVERLAYS');
    for (const o of f.overlays) console.log('  ' + JSON.stringify(o));
    break;
  }

  case 'links': {
    const r = await evaluate(`JSON.stringify([...document.querySelectorAll('a[href]')]
      .map(a => ({ t: (a.innerText || '').trim(), h: a.getAttribute('href') }))
      .filter(x => x.t))`);
    const arr = JSON.parse(r || '[]');
    console.log('COUNT ' + arr.length);
    for (const a of arr) console.log(JSON.stringify(a));
    break;
  }

  case 'cards': {
    const r = await evaluate(`JSON.stringify([...document.querySelectorAll('[class*=card],[class*=cate],[class*=scene],[class*=tool],[class*=item]')]
      .map(e => {
        const b = e.getBoundingClientRect();
        return {
          cls: (e.className || '').toString().slice(0, 70),
          t: (e.innerText || '').trim().replace(/[\\r\\n\\t]+/g, ' | ').slice(0, 160),
          w: Math.round(b.width), h: Math.round(b.height), x: Math.round(b.x), y: Math.round(b.y),
        };
      })
      .filter(x => x.w > 40 && x.h > 30 && x.t))`);
    const arr = JSON.parse(r || '[]');
    console.log('COUNT ' + arr.length);
    for (const c of arr) console.log(JSON.stringify(c));
    break;
  }

  case 'text': {
    const st = JSON.parse(await pageState());
    console.log('HREF ' + st.href);
    console.log(st.text);
    break;
  }

  default:
    console.error('未知命令：' + cmd);
    process.exit(2);
}

ws.close();
console.log('DONE');
process.exit(0);
