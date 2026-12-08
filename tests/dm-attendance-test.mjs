// 부서 관리에서 적은 주일의 출석은 출석 화면에서 바꾸지 못한다 — node tests/dm-attendance-test.mjs (프로젝트 폴더에서)
import { createServer } from 'vite';
const server = await createServer({ server: { middlewareMode: true, hmr: false }, appType: 'custom', logLevel: 'error' });
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { c ? pass++ : fail++; console.log((c ? 'OK   ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(x).slice(0, 400))); };
try {
	const { registry: R } = await server.ssrLoadModule('/src/lib/registry/store.svelte.ts');
	const { auth } = await server.ssrLoadModule('/src/lib/registry/auth.svelte.ts');
	const { dm } = await server.ssrLoadModule('/src/lib/registry/dm.svelte.ts');
	const { recentSundays } = await server.ssrLoadModule('/src/lib/registry/weeks.ts');
	const { render } = await server.ssrLoadModule('svelte/server');
	const Page = (await server.ssrLoadModule('/src/routes/(app)/attendance/+page.svelte')).default;
	const { CATEGORIES } = await server.ssrLoadModule('/src/lib/registry/config.ts');
	R.save = () => {};
	R.d.categories = CATEGORIES;
	auth.user = { id: 1, is_super: true, status: '사용' };
	auth.perms = { edit: true, export: true, visit: true, admin: true };
	const day = recentSundays(53).at(-1);
	R.d.people = ['가연결', '나직접'].map((name, i) => ({ id: 'p' + i, name, category_id: 'm.a.a', gender: 'F', birth_date: null }));
	R.d.statusEvents = R.d.people.map((p) => ({ id: 's' + p.id, person_id: p.id, kind: '등록', event_date: '2020-01-01' }));
	R.d.officeTerms = []; R.d.faithEvents = []; R.d.groupMembers = []; R.d.smallGroups = []; R.d.attendance = {};
	dm.att = { [day]: { p0: true } };
	ok('부서 관리 기록이 있는 사람을 가려냄', R.fromDm('p0', day) === true && R.fromDm('p1', day) === false);
	const html = render(Page, {}).body;
	const sw = [...html.matchAll(/<input[^>]*type="checkbox"[^>]*aria-label="([^"]*출석[^"]*)"[^>]*>/g)].map((m) => m[0]);
	ok('두 사람 모두 명단에 있음', sw.length === 2, sw);
	const linked = sw.find((x) => x.includes('가연결')) ?? '', own = sw.find((x) => x.includes('나직접')) ?? '';
	ok('연결된 사람: 켜진 채 잠김', /\bchecked\b/.test(linked) && /\bdisabled\b/.test(linked), linked);
	ok('직접 적는 사람: 누를 수 있음', own !== '' && !/\bdisabled\b/.test(own), own);
	ok('부서 관리 표시는 한 사람에게만', (html.match(/>부서 관리<\/span>/g) ?? []).length === 1);
	R.setAttendance(day, 'p0', R.attendanceMark('p0', day)?.present ?? false, '메모');
	ok('특이사항만 적어도 부서 관리의 출석이 교적 기록으로 옮겨지지 않음', R.attendanceMark('p0', day).present === false && R.attended('p0', day) === true);
} finally { await server.close(); }
console.log(`\n통과 ${pass} / 실패 ${fail}`); process.exit(fail ? 1 : 0);
