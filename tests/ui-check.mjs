// 화면 시험: 로그인 → 교적 카드에서 이력 고치기·지우기 → 연결이 끊겼을 때 → 주요 화면이 오류 없이 열리는지
//   먼저 tests/raju-auth-flow.php 를 돌리고(시험 사이트와 자료가 tests/env/ra 에 남음), BASE_PATH=/cm npm run build 를 한 뒤
//   node tests/ui-check.mjs      (환경 변수: CM_PHP, CM_BROWSER, CM_TEST_PORT)
import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const PORT = process.env.CM_TEST_PORT || '8297', DBG = 9417, H = `http://127.0.0.1:${PORT}`;
const env = path.resolve('tests/env/ra');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'OK   ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(x)?.slice(0, 500))); };
cpSync('build', path.join(env, 'www/cm'), { recursive: true });
const php = spawn(process.env.CM_PHP || 'C:/xampp/php/php.exe', ['-d', 'opcache.enable=0', '-S', `127.0.0.1:${PORT}`, '-t', path.join(env, 'www'), path.join(env, 'router.php')], { stdio: 'ignore' });
const prof = mkdtempSync(path.join(tmpdir(), 'cmui-'));
const br = spawn(process.env.CM_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', ['--headless=new', '--disable-gpu', `--remote-debugging-port=${DBG}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let ws;
try {
	let page;
	for (let i = 0; i < 60 && !page; i++) { try { page = (await (await fetch(`http://127.0.0.1:${DBG}/json`)).json()).find((x) => x.type === 'page'); } catch { /* 아직 */ } if (!page) await sleep(300); }
	ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((r) => (ws.onopen = r));
	let id = 0; const wait = new Map(); let errs = [];
	ws.onmessage = (m) => {
		const d = JSON.parse(m.data);
		if (d.id) { wait.get(d.id)?.(d.result ?? d.error); wait.delete(d.id); }
		if (d.method === 'Runtime.exceptionThrown') errs.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
		if (d.method === 'Page.javascriptDialogOpening') void send('Page.handleJavaScriptDialog', { accept: true });
	};
	const send = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
	const ev = async (js) => { const r = await send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true }); return r.exceptionDetails ? { error: r.exceptionDetails.exception?.description } : r.result?.value; };
	const until = async (js, ms = 10000) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(150)) if ((await ev(js)) === true) return true; return false; };
	const go = async (u, ready) => { await send('Page.navigate', { url: H + u }); return until(ready); };
	const card = (h) => `[...document.querySelectorAll('.card')].find(c=>c.querySelector('h2')?.textContent.includes('${h}'))`;
	const tab = (t) => ev(`[...document.querySelectorAll('.tabs button')].find(b=>b.textContent.trim()==='${t}').click()`);
	const click = (scope, t) => ev(`[...${scope}.querySelectorAll('button')].find(b=>b.textContent.trim()==='${t}').click()`);
	const set = (scope, label, v) => ev(`(()=>{const l=[...${scope}.querySelectorAll('label')].find(l=>l.textContent.trim().startsWith('${label}'));const i=l.querySelector('input,select');i.value='${v}';i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new Event('change',{bubbles:true}))})()`);
	const rows = (h) => ev(`[...${card(h)}.querySelectorAll('tbody tr')].map(r=>r.innerText.replace(/\\s+/g,' ').trim())`);
	await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
	await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 900, deviceScaleFactor: 1, mobile: false });

	await go('/cm/', `!!document.querySelector('input[type=password]')`);
	await ev(`(()=>{const p=document.querySelector('input[type=password]');const f=p.form;f.querySelector('input[type=text],input[name=login_id]').value='admin';p.value='admin-pass-1';f.requestSubmit()})()`);
	ok('통합 로그인을 거쳐 대시보드로 들어옴', await until(`location.pathname==='/cm/'&&!!document.querySelector('#absent')`), await ev('location.href+document.body.innerText.slice(0,200)'));

	const P = '/cm/55555555-5555-4555-8555-000000000010';
	ok('교적 카드 열림', await go(P, `!!document.querySelector('.tabs button')`));
	await tab('재적 이력'); await sleep(300);
	await set(card('재적 이력'), '기록', '등록'); await set(card('재적 이력'), '날짜', '2020-01-05'); await click(card('재적 이력'), '재적 기록 추가'); await sleep(200);
	await set(card('재적 이력'), '기록', '별세'); await click(card('재적 이력'), '재적 기록 추가'); await sleep(200);
	ok('날짜 없이 적은 별세가 지금 상태', (await ev(`${card('재적 이력')}.querySelector('h2').innerText`))?.includes('별세'), await rows('재적 이력'));
	await ev(`[...${card('재적 이력')}.querySelectorAll('tbody tr')].find(r=>r.innerText.includes('별세')).querySelector('button[aria-label$=삭제]').click()`); await sleep(300);
	ok('잘못 넣은 기록을 지우면 다시 재적', (await ev(`${card('재적 이력')}.querySelector('h2').innerText`))?.includes('재적') && (await rows('재적 이력')).length === 1, await rows('재적 이력'));
	await ev(`${card('재적 이력')}.querySelector('button[aria-label$=수정]').click()`); await sleep(200);
	await set(card('재적 이력'), '날짜', '2019-03-03'); await click(card('재적 이력'), '수정 저장'); await sleep(200);
	ok('기록의 날짜를 고침', (await rows('재적 이력'))[0]?.includes('2019-03-03'), await rows('재적 이력'));

	await tab('신급·직분'); await sleep(300);
	for (const [r, d] of [['시무', '2000-01-01'], ['은퇴', '2020-01-01']]) { await set(card('직분 이력'), '직분', '권사'); await sleep(150); await set(card('직분 이력'), '구분', r); await set(card('직분 이력'), '임직일', d); await click(card('직분 이력'), '직분 기록 추가'); await sleep(250); }
	ok('시무 뒤에 은퇴를 적으면 은퇴권사, 시무는 그날로 끝남', (await ev(`${card('직분 이력')}.querySelector('h2').innerText`))?.includes('은퇴권사') && (await rows('직분 이력')).some((x) => x.includes('시무 2000-01-01 2020-01-01')), await rows('직분 이력'));
	for (const [t, h] of [['교육', '교육 · 수료'], ['메모·동의', '동의 기록']]) {
		await tab(t); await sleep(250);
		await ev(`${card(h)}.querySelector('form').requestSubmit()`); await sleep(250);
		await ev(`${card(h)}.querySelector('button[aria-label$=수정]').click()`); await sleep(250);
		ok(`${h}: 추가하고 고치기 칸이 열림`, (await ev(`[...${card(h)}.querySelectorAll('button')].some(b=>b.textContent.trim()==='수정 저장')`)) === true, await rows(h));
	}
	await sleep(1500);
	ok('저장 오류 안내 없음', !(await ev(`document.querySelector('.warn')?.innerText ?? ''`)), await ev(`document.querySelector('.warn')?.innerText`));

	await send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
	await tab('메모·동의'); await sleep(200);
	await ev(`(()=>{const i=document.querySelector('input[placeholder="메모 입력"]');i.value='끊긴 동안 쓴 메모';i.dispatchEvent(new Event('input',{bubbles:true}));i.form.requestSubmit()})()`);
	ok('동의를 고치던 중이어도 메모는 새로 추가됨', await until(`${card('담당자 메모')}.innerText.includes('끊긴 동안 쓴 메모')`));
	ok('인터넷이 끊기면 안내가 나오고 내용은 남음', (await until(`(document.querySelector('.warn')?.innerText??'').includes('자동으로 다시')`)) && (await ev(`document.body.innerText.includes('끊긴 동안 쓴 메모')`)));
	await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
	ok('이어지면 저절로 저장되고 안내가 사라짐', await until(`!document.querySelector('.warn')`, 20000));
	await go(P, `!!document.querySelector('.tabs button')`); await tab('메모·동의'); await sleep(300);
	ok('새로 열어도 메모가 남아 있음', (await ev(`document.body.innerText.includes('끊긴 동안 쓴 메모')`)) === true);

	for (const u of ['', 'members', 'newcomers', 'communities', 'communities/roster', 'households', 'households/55555555-5555-4555-8555-000000000001', 'attendance', 'visits', 'orgs', 'stats', 'reports', 'documents', 'settings?tab=%EB%B0%B1%EC%97%85', 'settings?tab=%EC%97%B0%EA%B0%84%20%EC%84%A4%EC%A0%95', 'manual', 'privacy']) {
		errs = [];
		const up = await go('/cm/' + u, `!!document.querySelector('h1,h2')&&!document.body.innerText.includes('불러오는 중')`); await sleep(400);
		ok(`화면: /${decodeURIComponent(u)}`, up && !errs.length, [errs, await ev('document.body.innerText.slice(0,200)')]);
	}
} catch (e) { fail++; console.error(e); } finally {
	ws?.close(); br.kill(); php.kill(); await sleep(800);
	try { rmSync(prof, { recursive: true, force: true }); } catch { /* 브라우저가 아직 잡고 있으면 둠 */ }
	console.log(`\n${pass} 통과, ${fail} 실패`);
	process.exit(fail ? 1 : 0);
}
