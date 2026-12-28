// 재적·직분의 '지금 값', 음력 생일, 공휴일, 새해 설정, 이력 고치기, 저장이 끊겼을 때 — node tests/rules-test.mjs (프로젝트 폴더에서)
import { createServer } from 'vite';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'OK   ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(x))); };
const load = (p) => server.ssrLoadModule('/src/lib/registry/' + p);
try {
	const { latestStatus, liveOffices, currentOffice, currentStatus, officeTitle } = await load('derive.ts');
	const st = (...xs) => currentStatus(xs.map(([kind, event_date = null], i) => ({ id: String(i), kind, event_date }))).label;
	ok('등록 뒤 날짜 모르는 별세 → 별세', st(['등록', '2020-01-01'], ['별세']) === '별세');
	ok('날짜 모르는 별세를 먼저, 등록을 나중에 넣어도 별세', st(['별세'], ['등록', '2020-01-01']) === '별세');
	ok('날짜 모르는 전출 뒤 복적 → 재적', st(['등록', '2020-01-01'], ['전출'], ['복적', '2024-01-01']) === '재적');
	ok('날짜 모르는 보류 뒤 전출 → 전출', st(['등록', '2020-01-01'], ['보류'], ['전출', '2021-01-01']) === '전출');
	ok('지난 보류를 나중에 채워 넣어도 별세 그대로', st(['등록', '2010-01-01'], ['별세', '2022-01-01'], ['보류', '2015-01-01']) === '별세');
	const of = (...xs) => { const t = currentOffice(xs.map(([office, rank_status, start_date = null, end_date = null], i) => ({ id: String(i), office, rank_status, start_date, end_date }))); return t ? officeTitle(t) : ''; };
	ok('장로 시무 뒤 은퇴 → 은퇴장로', of(['장로', '시무', '2000-01-01'], ['장로', '은퇴', '2020-01-01']) === '은퇴장로');
	ok('권사 시무 뒤 날짜 모르는 은퇴 → 은퇴권사', of(['권사', '시무', '2000-01-01'], ['권사', '은퇴']) === '은퇴권사');
	ok('날짜 모르는 은퇴가 있고 지난 시무를 채워 넣음 → 은퇴권사', of(['권사', '은퇴'], ['권사', '시무', '2000-01-01']) === '은퇴권사');
	ok('목사 시무 뒤 사임 → 직분 없음', of(['목사', '시무', '2000-01-01'], ['목사', '사임', '2020-01-01']) === '');
	ok('사임한 뒤 다시 시무 → 목사', of(['목사', '사임', '2010-01-01', '2010-01-01'], ['목사', '시무', '2020-01-01']) === '목사');
	ok('휴직 뒤 날짜 없는 시무 → 장로', of(['장로', '휴직', '2020-01-01'], ['장로', '시무']) === '장로');

	// 서버(PHP)와 화면(TS)의 규칙이 같은지: 아무렇게나 만든 이력 3,000개씩
	const php = [process.env.CM_PHP, 'C:/xampp/php/php.exe', '/usr/bin/php'].find((x) => x && existsSync(x));
	if (php) {
		let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
		const pick = (l) => l[rnd(l.length)];
		const day = () => (rnd(3) ? `20${10 + rnd(5)}-01-01` : null);
		const S = Array.from({ length: 3000 }, () => Array.from({ length: 1 + rnd(5) }, (_, i) => ({ id: i, kind: pick(['등록', '전입', '복적', '보류', '보관', '전출', '별세', '제적']), event_date: day() })));
		const O = Array.from({ length: 3000 }, () => Array.from({ length: 1 + rnd(5) }, (_, i) => ({ id: i, office: pick(['장로', '권사']), rank_status: pick(['시무', '은퇴', '사임', '휴직', '원로', '명예']), start_date: day(), end_date: rnd(4) ? null : '2016-01-01' })));
		const code = `require 'server/api/lib/data.php'; $d = json_decode(stream_get_contents(STDIN), true); echo json_encode([array_map(fn($l) => status_latest($l)['id'], $d[0]), array_map(fn($l) => array_column(office_live($l), 'id'), $d[1])]);`;
		const out = JSON.parse(spawnSync(php, ['-r', code], { input: JSON.stringify([S, O]), maxBuffer: 1e8 }).stdout.toString());
		ok('재적 규칙이 서버와 같음', S.every((l, i) => latestStatus(l).id === out[0][i]));
		ok('직분 규칙이 서버와 같음', O.every((l, i) => JSON.stringify(liveOffices(l).map((t) => t.id)) === JSON.stringify(out[1][i])));
	} else console.log('(PHP 가 없어 서버 규칙 비교는 건너뜀)');

	const { lunarToSolar, birthdaysIn, nextBirthday } = await load('lunar.ts');
	const { koreanHolidays } = await load('calendar.ts');
	const table = { 2025: ['01-29', '10-06', '05-05'], 2026: ['02-17', '09-25', '05-24'], 2027: ['02-07', '09-15', '05-13'], 2028: ['01-27', '10-03', '05-02'], 2029: ['02-13', '09-22', '05-20'], 2030: ['02-03', '09-12', '05-09'] };
	for (const [y, t] of Object.entries(table)) { const g = [[1, 1], [8, 15], [4, 8]].map(([m, d]) => lunarToSolar(+y, m, d)?.slice(5)); ok(`${y}년 설·추석·부처님오신날`, g.join() === t.join(), g); }
	ok('음력 8월 15일생의 2026년 생일', birthdaysIn('1950-08-15', true, 2026)[0]?.date === '2026-09-25' && birthdaysIn('1950-08-15', true, 2026)[0].age === 76);
	ok('음력 섣달생: 만 나이는 음력 해로 셈', birthdaysIn('1950-12-10', true, 2027).every((b) => b.age === 2026 - 1950 || b.date > '2027-06'), birthdaysIn('1950-12-10', true, 2027));
	ok('양력 2월 29일생은 평년에 28일', birthdaysIn('2000-02-29', false, 2026)[0].date === '2026-02-28');
	ok('다음 생일은 내년으로 넘어감', nextBirthday('1990-01-03', false, '2026-12-28').date === '2027-01-03');
	const h = (y) => Object.fromEntries(koreanHolidays(y).map((x) => [x.date, x.title]));
	ok('노동절·제헌절은 2026년부터', h(2026)['2026-05-01'] === '노동절' && h(2026)['2026-07-17'] === '제헌절' && !h(2025)['2025-05-01'] && !h(2025)['2025-07-17']);
	ok('2027년 제헌절(토) 대체공휴일', h(2027)['2027-07-19'] === '대체공휴일', h(2027));
	ok('표에 없는 2031년 설날도 나옴', Object.values(h(2031)).includes('설날'));

	const { isHolidayTitle } = await load('plan-import.ts');
	for (const t of ['추석', '추석 연휴', '설날(대체공휴일)', '광복절', '삼일절 휴무', '설 연휴 시작']) ok(`공휴일로 봄: ${t}`, isHolidayTitle(t));
	for (const t of ['광복절 연합예배', '어린이날 전교인 체육대회', '추석 감사예배', '제직회']) ok(`행사로 남김: ${t}`, !isHolidayTitle(t));
	const { parseDate } = await load('member-import.ts');
	ok("생년월일 '28.3.5' → 1928", parseDate('28.3.5', true) === '1928-03-05' && parseDate('62.4.5', true) === '1962-04-05' && parseDate('15.4.5', true) === '2015-04-05');
	ok("등록일 '05.3.6' → 2005", parseDate('05.3.6') === '2005-03-06');

	// ---- 저장소 ----
	const { registry: R } = await load('store.svelte.ts');
	const { auth, ApiError } = await load('auth.svelte.ts');
	const { sync } = await load('sync.svelte.ts');
	const save = R.save; R.save = () => {};
	auth.user = { id: 'u1', name: '시험', is_super: true, status: '사용' };
	auth.perms = { edit: true, export: true, visit: true, admin: true };
	R.d.communityList = [{ key: 'a', name: '1교구', from: 1900, to: 2100 }];
	const { defaultSettings } = await load('year-settings.ts');
	R.d.yearSettings = { 2026: { ...defaultSettings(2026), motto: '올해 표어', ageMode: '연 나이', absentWeeks: 5, societies: { 바울: { from: 1960, to: 1969 }, 막내: { from: 1970, to: 2100 } }, promoteDate: '2026-03-01' } };
	const n = R.settingsFor(2027);
	ok('새해: 지난해 설정을 이어서 씀', n.year === 2027 && n.ageMode === '연 나이' && n.absentWeeks === 5 && n.promoteDate === '2027-03-01' && n.motto === '', n);
	ok('새해: 전도회 출생 연도는 한 해씩 뒤로', n.societies.바울.from === 1961 && n.societies.바울.to === 1970 && n.societies.막내.to === 2100 && R.d.yearSettings[2026].societies.바울.from === 1960, n.societies);

	R.d.categories = ['m', 'm.a', 'm.a.a', 'dead', 'move', 'keep', 'o'].map((id) => ({ id, parent_id: null, name: id, sort_order: 1 }));
	R.d.people = [{ id: 'p1', name: '홍길동', category_id: 'm.a.a' }];
	R.addStatus({ person_id: 'p1', kind: '등록', event_date: '2010-01-01', reason: null, church: null });
	R.addStatus({ person_id: 'p1', kind: '별세', event_date: '2025-01-01', reason: null, church: null });
	ok('별세를 적으면 교인구분도 별세', R.d.people[0].category_id === 'dead');
	R.addStatus({ person_id: 'p1', kind: '등록', event_date: '2005-01-01', reason: null, church: null });
	ok('지난 등록을 채워 넣어도 교인구분은 그대로', R.d.people[0].category_id === 'dead');
	R.removeRecord('statusEvents', R.d.statusEvents.find((e) => e.kind === '별세').id);
	ok('잘못 넣은 별세를 지우면 다시 교인', R.d.people[0].category_id === 'm.a.a' && R.d.statusEvents.length === 2);
	ok('지운 내용이 변경 이력에 남음', R.d.changeLog.some((l) => l.field === '재적 이력 삭제' && l.before.includes('별세')));
	R.addOffice({ person_id: 'p1', office: '장로', rank_status: '시무', start_date: '2000-01-01', end_date: null, church: null, note: null });
	R.addOffice({ person_id: 'p1', office: '장로', rank_status: '은퇴', start_date: '2020-01-01', end_date: null, church: null, note: null });
	ok('은퇴를 적으면 앞의 시무가 그날로 끝남', R.d.officeTerms[0].end_date === '2020-01-01' && !R.d.officeTerms[1].end_date);
	R.updateRecord('officeTerms', R.d.officeTerms[1].id, { rank_status: '원로' });
	ok('직분 이력 고치기', R.d.officeTerms[1].rank_status === '원로' && R.d.changeLog.some((l) => l.field === '직분 이력 수정' && l.after.includes('원로')));
	R.d.households = [{ id: 'h1', no: 'H-001' }, { id: 'h7', no: 'H-007' }];
	ok('세대 번호는 가장 큰 번호 다음', R.createHousehold(null).no === 'H-008');
	R.d.householdMembers = [{ id: 'hm', household_id: 'h1', person_id: 'p1', sort_order: 1 }];
	ok('사람이 있는 세대는 지우지 않음', !R.deleteHousehold('h1') && R.deleteHousehold('h7'));

	// ---- 저장이 끊겼을 때: 고친 내용을 버리지 않는다 ----
	R.save = save;
	const box = new Map();
	globalThis.sessionStorage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v), removeItem: (k) => box.delete(k) };
	let mode = 'net'; const sent = [];
	auth.api = async (method, path, body) => {
		if (path === '/sync') {
			if (mode === 'net') throw new ApiError('network', '연결 안 됨', 0);
			if (mode === '422') throw new ApiError('sync_rejected', '거절', 422);
			if (mode === '401') { auth.beforeLogin(); throw new ApiError('login', '로그인', 401); }
			sent.push(...body.ops); return { version: 2, prev: 1, files: {} };
		}
		if (path === '/bootstrap') return { version: 5, tables: {} };
		return { version: 1 };
	};
	sync.baseline(JSON.parse(JSON.stringify(R.d)), 1);
	R.d.people[0].name = '홍길순'; R.save(); await sync.flushNow();
	ok('연결이 끊기면 고친 내용이 화면에 남음', R.d.people[0]?.name === '홍길순' && sync.hasPending() && R.saveError.includes('자동으로 다시'), R.saveError);
	mode = 'ok'; await sync.flushNow();
	ok('연결되면 저장되고 안내가 사라짐', sent.some((o) => o.t === 'people' && o.set.name === '홍길순') && !sync.hasPending() && R.saveError === '', [sent, R.saveError]);
	mode = '401'; R.d.people[0].name = '홍길자'; R.save(); await sync.flushNow();
	ok('로그인이 풀리면 이 탭에 맡겨 둠', box.size === 1 && !sync.hasPending());
	mode = 'ok'; sent.length = 0; const left = await sync.restoreStash();
	ok('다시 로그인하면 이어서 저장', left === '' && sent.some((o) => o.set?.name === '홍길자') && box.size === 0, sent);
	mode = '401'; R.d.people[0].name = '홍길수'; R.save(); await sync.flushNow(); auth.user.id = 'u2'; mode = 'ok'; sent.length = 0; await sync.restoreStash();
	ok('다른 사람이 로그인하면 저장하지 않고 버림', sent.length === 0 && box.size === 0);
	mode = '422'; R.d.people[0].name = '거절'; R.save(); await sync.flushNow();
	ok('서버가 거절하면 서버의 값으로 되돌림', R.d.people.length === 0 && !sync.hasPending() && R.saveError.includes('거절'), R.saveError);
} catch (e) { fail++; console.error(e); } finally {
	await server.close();
	console.log(`\n${pass} 통과, ${fail} 실패`);
	process.exit(fail ? 1 : 0);
}
