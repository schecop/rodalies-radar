/* global process, setTimeout, fetch, WebSocket, Buffer, console */
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const port = Number(process.env.DEMO_CDP_PORT || 19337);
const demoPort = Number(process.env.DEMO_PORT || 4179);
const demoUrl = `http://127.0.0.1:${demoPort}`;
const evidence = join(tmpdir(), 'rodalies-dashboard-evidence');
const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const proc = spawn(
  edge,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${join(tmpdir(), 'rodalies-demo-cdp')}`,
    'about:blank',
  ],
  { windowsHide: true, stdio: 'ignore' },
);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let ws;
try {
  let tabs;
  for (let i = 0; i < 60; i++) {
    try {
      tabs = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
      break;
    } catch {
      await pause(100);
    }
  }
  if (!tabs) throw Error('Edge did not start');
  ws = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      if (m.error) reject(Error(m.error.message));
      else resolve(m.result);
    }
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) =>
    (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result
      .value;
  const wait = async (expression) => {
    for (let i = 0; i < 80; i++) {
      if (await evaluate(expression)) return;
      await pause(100);
    }
    throw Error(
      `Timeout: ${expression}: ${await evaluate('location.href + " / " + document.body.innerText')}`,
    );
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await mkdir(evidence, { recursive: true });
  await fetch(`${demoUrl}/__fixture?mode=down`);
  for (const [name, width, height] of [
    ['desktop', 1440, 1000],
    ['mobile', 390, 1000],
  ]) {
    await send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 500,
    });
    await send('Page.navigate', { url: demoUrl + '/' });
    await wait("document.body.innerText.includes('Personas avisadas')");
    if (!(await evaluate("document.body.innerText.includes('Tiempo real no disponible')")))
      throw Error('503 state missing');
    const dimensions = await evaluate(
      '({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})',
    );
    if (dimensions.scroll > dimensions.width)
      throw Error(`Horizontal overflow ${JSON.stringify(dimensions)}`);
    const shot = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(join(evidence, `${name}.png`), Buffer.from(shot.data, 'base64'));
    for (const label of ['Uso y necesidades', 'Renfe y avisos', 'Calidad del agente']) {
      await evaluate(
        `Array.from(document.querySelectorAll('nav button')).find(x=>x.textContent===${JSON.stringify(label)}).click()`,
      );
      await wait(`document.querySelector('.view-title')?.textContent===${JSON.stringify(label)}`);
      const size = await evaluate(
        '({width:document.documentElement.clientWidth,scroll:document.documentElement.scrollWidth})',
      );
      if (size.scroll > size.width)
        throw Error(`${label}: horizontal overflow ${JSON.stringify(size)}`);
    }
    console.log(
      `${name}: all four views, 503 state, no horizontal overflow; screenshot ${join(evidence, `${name}.png`)}`,
    );
    if (name === 'desktop') {
      await evaluate(
        "(()=>{const e=document.querySelector('input[type=password]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'incorrect');e.dispatchEvent(new Event('input',{bubbles:true}));})()",
      );
      await wait(
        "Array.from(document.querySelectorAll('button')).find(x=>x.textContent.startsWith('Cargar revis'))?.disabled === false",
      );
      await evaluate(
        "Array.from(document.querySelectorAll('button')).find(x=>x.textContent.startsWith('Cargar revis')).click()",
      );
      await wait("document.body.innerText.includes('Token no v\u00e1lido')");
      const unauthorized = await evaluate(
        "fetch('/api/review',{headers:{Authorization:'Bearer wrong'}}).then(r=>r.status)",
      );
      const authorized = await evaluate(
        "fetch('/api/review',{headers:{Authorization:'Bearer demo'}}).then(r=>r.status)",
      );
      if (unauthorized !== 401 || authorized !== 200) throw Error('auth check failed');
      console.log('Review endpoint: 401 incorrect token, 200 demo token');
      await evaluate(
        `Array.from(document.querySelectorAll('nav button')).find(x=>x.textContent.startsWith('Uso y')).click()`,
      );
      await wait("document.querySelector('#feedback-title') !== null");
      await evaluate(
        "(()=>{const e=document.querySelector('input[type=password]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,'demo');e.dispatchEvent(new Event('input',{bubbles:true}));})()",
      );
      await wait("!document.querySelector('.feedback-inbox form button').disabled");
      await evaluate("document.querySelector('.feedback-inbox form').requestSubmit()");
      await wait("document.querySelector('.feedback-inbox article') !== null");
      console.log('Feedback UI: valid demo token opens the inbox');
      await evaluate(
        `Array.from(document.querySelectorAll('nav button')).find(x=>x.textContent.startsWith('Calidad')).click()`,
      );
      await wait("document.querySelector('#revision') !== null");
      await wait("!document.querySelector('#revision button:last-child').disabled");
      await evaluate("document.querySelector('#revision button:last-child').click()");
      await wait("document.querySelector('#revision tbody tr') !== null");
      await evaluate("document.querySelector('#revision').scrollIntoView()");
      const reviewShot = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(join(evidence, 'review.png'), Buffer.from(reviewShot.data, 'base64'));
      console.log(`Review UI opened; screenshot ${join(evidence, 'review.png')}`);

      await evaluate("fetch('/__fixture?mode=error')");
      await evaluate(
        "Array.from(document.querySelectorAll('button')).find(x=>x.textContent==='24 h').click()",
      );
      await wait("document.body.innerText.includes('Se muestran los resultados anteriores')");
      if (!(await evaluate("document.body.innerText.includes('Periodo: 7 d\u00edas')")))
        throw Error('Previous period mislabeled');
      console.log('Failed refresh retains correctly labelled prior values');
      await evaluate("fetch('/__fixture?mode=empty')");
      await evaluate(
        "Array.from(document.querySelectorAll('button')).find(x=>x.textContent==='30 d\u00edas').click()",
      );
      await wait("document.body.innerText.includes('Periodo: 30 d\u00edas')");
      if (!(await evaluate("document.body.innerText.includes('sin datos (0/0)')")))
        throw Error('Empty state missing');
      console.log('Empty fixture displays no-data denominators');
      await evaluate("fetch('/__fixture?mode=down')");
    }
  }
} finally {
  ws?.close();
  proc.kill();
}
