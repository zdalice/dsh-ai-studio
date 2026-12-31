// 通过 CDP 精确关闭由验证脚本启动的无头 Chrome。
// 不用 Get-Process chrome | Stop-Process：那会连带杀掉用户自己的浏览器。
const PORT = Number(process.argv[2] || 9600);
const version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res);
  ws.addEventListener('error', rej);
});
ws.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
await new Promise((r) => setTimeout(r, 1500));
console.log('已请求关闭验证用 Chrome');
process.exit(0);
