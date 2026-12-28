// 교적 데이터 저장소(화면용). 모든 자료는 서버(PHP + MariaDB)에 있고, 로그인하면 bootstrap 으로 한 번에 받아 이 클래스의
// registry.d 에 담는다. 화면은 registry.* 만 부른다.
//  - 읽기: 메모리의 registry.d 에서 바로 계산한다.
//  - 쓰기: 이 클래스의 메서드가 registry.d 를 고치고 save() 를 부르면, sync.svelte.ts 가 바뀐 칸만 서버에 저장한다.
//  - 권한은 서버가 계산해서 내려 준 값(registry.perms)을 보여 주기만 한다. 서버는 모든 요청에서 로그인·등급을 다시 확인한다.
//  - 화면 데이터와 서버 표의 대응은 tables.ts(화면 쪽)와 server/api/lib/data.php(서버 쪽)에 있다.
import type * as T from './types.ts';
import { POLICY_VERSION } from './types.ts';
import { auth } from './auth.svelte.ts';
import { sync } from './sync.svelte.ts';
import { dm } from './dm.svelte.ts';
import { CODECS, type Row } from './tables.ts';
import { hrefTo } from './paths.ts';
import { categoryPath, currentFaith, currentOffice, currentStatus, latestStatus, liveOffices, officeTitle, registeredOn } from './derive.ts';
import { birthdaysIn } from './lunar.ts';
import { isoDate, koreanHolidays, nowStamp, todayIso, type CalItem } from './calendar.ts';
import { extractCareEvents, type CareEvent } from './care-events.ts';
import { MAX_CATEGORY_DEPTH, parseRank } from './types.ts';
import { defaultSettings, eduDeptFor, inRange, type YearSettings } from './year-settings.ts';
import { DEFAULT_BACKUP, DEFAULT_CERT, DEFAULT_CHURCH, DEFAULT_CODES, type BackupCfg, type CertForm, type ChurchInfo, type Codes, guessGender } from './site-settings.ts';
import { ageCfg } from './age-mode.svelte.ts';
import { catId, fixCat, type L2Code } from './config.ts';
import type { ImportRow } from './member-import.ts';


// 공동체(1단계) 한 줄: key = 처음 이름(아이콘용), from·to = 기본 출생 연도 기준
export interface CommunityRow { key: string; name: string; from: number; to: number }

// 문자 자주 쓰는 문구. [ ] 안은 보낼 때 고쳐 쓰는 자리, {이름}·{직분} 은 받는 사람마다 바뀜
export interface SmsTemplate { id: string; title: string; body: string }
const defaultSmsTemplates = (church: string): SmsTemplate[] => [
	{ id: '5a5a0001-0000-4000-8000-000000000001', title: '장례 안내', body: `■ 부고 ■ ${church} [직분] [이름] 님께서 [날짜]에 소천하셨습니다.
빈소: [장례식장] [호실]
발인: [날짜] [시간]
장지: [장지]
유족들에게 주님의 위로가 함께하시길 기도해 주시기 바랍니다.` },
	{ id: '5a5a0001-0000-4000-8000-000000000002', title: '결혼 안내', body: `■ 결혼 안내 ■ [직분] [이름] 님의 자녀 [신랑/신부 이름]의 결혼예배가 있습니다.
일시: [날짜] [시간]
장소: [예식장]
많은 축복과 기도 부탁드립니다. - ${church}` },
	{ id: '5a5a0001-0000-4000-8000-000000000003', title: '주일 예배 안내', body: `{이름} {직분}님, 이번 주일([날짜])은 [예배 내용]입니다. 함께 예배드려요. - ${church}` },
	{ id: '5a5a0001-0000-4000-8000-000000000004', title: '생일 축하', body: `{이름} {직분}님, 생일을 축하드립니다! 주님의 은혜와 평안이 늘 함께하시길 기도합니다. - ${church}` },
	{ id: '5a5a0001-0000-4000-8000-000000000005', title: '심방 안내', body: `{이름} {직분}님, [날짜] [시간]에 [교역자] 목사님이 심방하려고 합니다. 괜찮으신지 회신 부탁드립니다. - ${church}` }
];

// 교인 목록 일괄 수정 종류
export type BulkOp =
	| { kind: 'category'; category_id: string }
	| { kind: 'faith'; faith: T.FaithKind; date: string | null }
	| { kind: 'office'; office: T.OfficeName; rank: string; date: string | null; endOld: boolean }
	| { kind: 'group'; community: string; small_group: string };
// 교적 카드에서 고치고 지울 수 있는 이력들
export type HistTable = 'statusEvents' | 'faithEvents' | 'officeTerms' | 'affiliations' | 'educationRecords' | 'notes' | 'consents';
type HistRow = { id: string; person_id: string };
const HIST_NAME: Record<HistTable, string> = { statusEvents: '재적 이력', faithEvents: '신급 이력', officeTerms: '직분 이력', affiliations: '봉사', educationRecords: '교육', notes: '담당자 메모', consents: '동의 기록' };
export interface Data {
	people: T.Person[];
	categories: T.Category[];
	households: T.Household[];
	householdMembers: T.HouseholdMember[];
	statusEvents: T.StatusEvent[];
	faithEvents: T.FaithEvent[];
	officeTerms: T.OfficeTerm[];
	personGroups: T.PersonGroup[];
	smallGroups: T.SmallGroup[];
	groupNotes: T.GroupNote[];
	notes: T.Note[];
	legacyMemos: T.LegacyMemo[];
	consents: T.Consent[];
	changeLog: T.ChangeLogEntry[];
	accessLog: T.AccessLogEntry[];
	visits: T.Visit[];
	affiliations: T.Affiliation[];
	events: T.ChurchEvent[];
	educationCourses: T.EducationCourse[];
	educationRecords: T.EducationRecord[];
	orgUnits: T.OrgUnit[];
	meetings: T.MeetingOfficer[];
	// 출석은 두 가지를 따로 저장 (소그룹에 속한 교인은 한 주일에 기록이 2개)
	attendance: Record<string, Record<string, T.AttendanceMark>>; // 1) 주일 오전예배 출석: 주일 날짜 → 사람 id
	worshipTotals?: Record<string, number>; // 1) 주일 오전예배 전체 출석 인원 (주일 날짜 → 인원). 명단 체크와 따로 입력
	groupAttendance?: Record<string, Record<string, T.AttendanceMark>>; // 2) 주일 오후 소그룹 모임 출석 (홈페이지 출석부에서 가져옴)
	smsTemplates?: SmsTemplate[]; // 문자 보내기의 자주 쓰는 문구 (모든 A 등급이 함께 씀)
	certRequests?: T.CertRequest[]; // 홈페이지에서 들어온 증명서 신청 (관리자 승인 후 직인 발급)
	yearSettings?: Record<string, YearSettings>; // 연간 설정 (연도 → 설정)
	churchInfo?: ChurchInfo; // 기본 설정: 교회 정보 · 로고 · 직인
	certForm?: CertForm; // 기본 설정: 증명서 양식
	codes?: Codes; // 기본 설정: 바꿀 수 있는 코드표 (심방 구분 · 전도회)
	backup?: BackupCfg; // 백업 설정
	communityNames?: Record<string, string>; // (예전 저장분) 공동체 이름 바꾼 것 (처음 이름 → 지금 이름)
	communityList?: CommunityRow[]; // 공동체 목록 (추가·삭제·이름 바꾸기를 하면 생김. 없으면 기본 3개)
}

// 서버에서 받기 전의 빈 데이터. 로그인하고 bootstrap 을 받으면 채워진다. (모든 자료는 서버 DB 에 있고 브라우저에는 저장하지 않음)
const emptyData = (): Data => ({
	people: [], categories: [], households: [], householdMembers: [], statusEvents: [], faithEvents: [], officeTerms: [],
	personGroups: [], smallGroups: [], groupNotes: [], notes: [], legacyMemos: [], consents: [], changeLog: [], accessLog: [],
	visits: [], affiliations: [], events: [], educationCourses: [], educationRecords: [], orgUnits: [], meetings: [],
	attendance: {}, certRequests: [], communityList: []
});
const now = nowStamp;
const today = todayIso;
const uid = () => crypto.randomUUID();

const NO_PERMS: T.Perms = { edit: false, export: false, visit: false, admin: false };

const fmt = (v: unknown) => (v === null || v === undefined || v === '' ? null : String(v));

class Registry {
	d = $state<Data>(emptyData());
	saveError = $state('');
	loaded = $state(false); // 서버에서 데이터를 받았는가
	features = $state({ sms: false, ai: false, finance: { available: false, path: 'fm' } }); // 외부 서비스(문자 발송·AI 분석)가 설정되어 켜져 있는가
	loading = $state(false);
	loadError = $state('');
	constructor() {
		sync.attach({
			data: () => this.d,
			reload: (force, idle) => this.reload(force, idle),
			refreshExtras: (idle) => dm.refresh(idle),
			setSaveError: (m) => { this.saveError = m; },
			// 서버가 사진·로고를 파일로 저장한 뒤 돌려준 주소로 바꿈 (그 사이 또 바꾸지 않았을 때만)
			applyFileUrl: (t, id, field, sent, url) => {
				const full = hrefTo('/api/v1' + url);
				if (t === 'people') { const p = this.d.people.find((x) => x.id === id); if (p && p.photo === sent) p.photo = full; }
				else if (t === 'site' && this.d.churchInfo) { if (field === 'logo') this.d.churchInfo.logo = full; else if (field === 'seal') this.d.churchInfo.seal = full; else if (field === 'favicon') this.d.churchInfo.favicon = full; }
			}
		});
	}

	// ---- 서버에서 받기 · 저장 ----
	/** 로그인한 뒤 내 등급으로 볼 수 있는 데이터를 한 번에 받는다 */
	async load() {
		if (this.loading) return;
		this.loading = true;
		this.loadError = '';
		try {
			const left = await sync.restoreStash(); // 로그인이 풀리기 직전에 고친 내용이 있으면 먼저 저장
			this.applyBootstrap(await auth.api('GET', '/bootstrap'));
			this.saveError = left;
			this.loaded = true;
			sync.start();
			void dm.refresh(); // 부서 관리와 연결되어 있으면 연결 정보와 출석을 받는다
		} catch (e) {
			this.loadError = e instanceof Error ? e.message : '데이터를 불러오지 못했습니다.';
		} finally {
			this.loading = false;
		}
	}
	/** 다른 사람이 저장했거나 저장이 거절되었을 때: 서버의 값으로 다시 받는다 */
	async reload(force = false, idle = false) {
		const b = await auth.api<Parameters<Registry['applyBootstrap']>[0]>('GET', '/bootstrap', undefined, { idle });
		if (!auth.user) return; // 받는 사이 로그아웃함
		// 받는 사이에 또 고쳤으면 그 내용을 덮어쓰지 않고, 저장이 끝난 뒤에 다시 받는다
		if (!force && sync.hasPending()) { sync.wantRefresh(); return; }
		sync.discard();
		this.applyBootstrap(b);
	}
	private applyBootstrap(b: { version: number; tables: Record<string, Row[]>; features?: { sms: boolean; ai: boolean; finance?: { available: boolean; path: string } } }) {
		this.features = { sms: !!b.features?.sms, ai: !!b.features?.ai, finance: { available: !!b.features?.finance?.available, path: b.features?.finance?.path || 'fm' } };
		const d = emptyData();
		for (const c of CODECS) { const rows = b.tables[c.name]; if (rows) c.load(d, rows, { visit: this.perms.visit }); }
		sync.baseline(d, b.version);
		this.d = d;
		// 올해 연간 설정의 나이 계산 방식을 화면 전체에 적용
		ageCfg.mode = this.settingsFor(new Date().getFullYear()).ageMode;
	}
	/** 로그아웃·세션 만료: 화면에 남은 교인 정보를 모두 지운다 */
	unload() {
		sync.stop();
		dm.clear();
		this.d = emptyData();
		this.loaded = false;
		this.loadError = '';
		this.saveError = '';
	}

	// ---- 샘플 데이터 (최고관리자): 가상 교인·출석 등을 넣어 화면을 둘러보고, 한 번에 지운다 ----
	/** 비어 있을 때만 넣는다. 실패하면 이유를 돌려주고, 성공하면 ''. */
	async loadSample(): Promise<string> {
		if (!this.isSuper) return '최고관리자만 넣을 수 있습니다.';
		if (this.d.people.length) return '이미 교인이 있어서 샘플을 넣지 않습니다. (샘플은 비어 있을 때만 넣을 수 있습니다)';
		try {
			const { buildSample } = await import('./sample.ts');
			Object.assign(this.d, await buildSample());
			sync.sampleMode = true;
			try { await sync.flushNow(); } finally { sync.sampleMode = false; }
			if (this.saveError) {
				// 나중에 샘플 표시 없이 저장되지 않도록, 보내지 못한 샘플은 버린다
				const why = this.saveError;
				await this.reload(true).catch(() => this.unload());
				return why;
			}
			await this.reload();
			return '';
		} catch (e) {
			return e instanceof Error ? e.message : '샘플을 넣지 못했습니다.';
		}
	}
	async sampleStatus(): Promise<{ people: number; samplePeople: number } | null> {
		if (!this.isSuper) return null;
		try { return await auth.api('GET', '/sample/status'); } catch { return null; }
	}
	/** 샘플로 넣은 자료만 지운다. 직접 입력한 자료는 그대로 남는다. */
	async deleteSample(): Promise<string> {
		try {
			await sync.flushNow();
			await auth.api('POST', '/sample/delete');
			await this.reload();
			return '';
		} catch (e) {
			return e instanceof Error ? e.message : '샘플을 지우지 못했습니다.';
		}
	}

	// 바뀐 칸을 서버에 저장하도록 알림 (0.4초 모아서 한 번에)
	private save() { sync.schedule(); }

	// ---- 회원·권한 ----
	// 지금 로그인한 회원. 승인(사용) 상태여야 교적을 볼 수 있음. 권한은 등급에서 오고, 최고관리자는 모든 권한
	get me(): T.AppUser | undefined { return auth.user ?? undefined; }
	get userId(): string { return auth.user?.id ?? ''; }
	gradeDef(g: T.Grade | null | undefined) { return auth.grades.find((x) => x.grade === g); }
	// 권한은 서버가 계산해서 내려 줌 (심방은 A 등급 고정). 화면의 확인은 편의일 뿐이고 서버가 모든 요청에서 다시 확인함
	get perms(): T.Perms { return auth.perms; }
	get isSuper(): boolean { return !!auth.user?.is_super && auth.user.status === '사용'; }

	// ---- 공동체 (1단계) 목록: 추가 · 삭제 · 이름 바꾸기 ----
	// key = 처음 이름(아이콘 고를 때 씀), from·to = 연간 설정이 없을 때 쓰는 출생 연도 기준
	get communities(): CommunityRow[] {
		return this.d.communityList ?? [];
	}
	private commList(): CommunityRow[] {
		if (!this.d.communityList) this.d.communityList = this.communities.map((c) => ({ ...c }));
		return this.d.communityList;
	}
	communityKey(name: string): string { return this.communities.find((c) => c.name === name)?.key ?? name; }
	addCommunity(name: string): string {
		const nn = name.trim();
		if (!this.canSetup) return '권한이 없습니다.';
		if (!nn) return `${this.t1} 이름을 적어 주세요.`;
		if (this.communities.some((c) => c.name === nn)) return '같은 이름이 이미 있습니다.';
		const list = this.commList();
		const key = list.some((c) => c.key === nn) ? `${nn}#${Date.now()}` : nn;
		list.push({ key, name: nn, from: 1900, to: 2100 });
		this.log('설정', `${this.t1} 추가: ${nn}`);
		return '';
	}
	// 소그룹이나 소속 교인이 남아 있으면 지우지 않음 (먼저 다른 공동체로 옮겨야 함)
	removeCommunity(name: string): string {
		if (!this.canSetup) return '권한이 없습니다.';
		if (this.communities.length <= 1) return `${this.t1}${this.josa(this.t1, '은')} 하나 이상 있어야 합니다.`;
		const groups = this.groupsIn(name).length;
		const people = this.d.personGroups.filter((pg) => pg.community === name).length;
		if (groups || people) return `${name}에 ${this.t2} ${groups}개 · 소속 교인 ${people}명이 있어 지울 수 없습니다. 먼저 다른 ${this.t1}${this.josa(this.t1, '으로')} 옮기거나 지워 주세요.`;
		this.d.communityList = this.commList().filter((c) => c.name !== name);
		for (const ys of Object.values(this.d.yearSettings ?? {})) delete ys.communities[name];
		this.log('설정', `${this.t1} 삭제: ${name}`);
		return '';
	}
	renameCommunity(oldName: string, newName: string): string {
		const nn = newName.trim();
		if (!this.canSetup) return '권한이 없습니다.';
		if (!nn || nn === oldName) return '';
		if (this.communities.some((c) => c.name === nn)) return '같은 이름이 이미 있습니다.';
		const row = this.commList().find((c) => c.name === oldName);
		if (row) row.name = nn;
		for (const g of this.d.smallGroups) if (g.community === oldName) g.community = nn;
		for (const pg of this.d.personGroups) if (pg.community === oldName) pg.community = nn;
		for (const ys of Object.values(this.d.yearSettings ?? {})) if (ys.communities[oldName]) { ys.communities[nn] = ys.communities[oldName]; delete ys.communities[oldName]; }
		this.log('설정', `${this.t1} 이름 바꿈: ${oldName} → ${nn}`);
		return '';
	}
	// 교회마다 부르는 이름: 1단계(공동체·교구·지역…), 2단계(소그룹·구역·목장·셀…)
	get t1(): string { return this.churchInfo.unit1 || '공동체'; }
	get t2(): string { return this.churchInfo.unit2 || '소그룹'; }
	// 담당 호칭: 모임을 맡은 사람 (전도해 온 분을 뜻하는 '인도자' 칸과는 다름)
	get tl(): string { return this.churchInfo.leader || '인도자'; }
	// 나이·성별 모임 이름 (전도회·선교회)
	get tm(): string { return this.churchInfo.society || '전도회'; }
	// 화면 글의 '공동체'·'소그룹'·'전도회'를 고른 이름으로 (탭·칸 이름처럼 값으로도 쓰는 글자를 보여 줄 때)
	tr(s: string): string { return s.replaceAll('공동체', this.t1).replaceAll('소그룹', this.t2).replaceAll('전도회', this.tm); }
	// 받침에 맞는 조사: josa('교구', '을') → '를', josa('지역', '을') → '을'
	josa(word: string, withBatchim: '을' | '이' | '은' | '과' | '으로'): string {
		const pairs = { 을: '를', 이: '가', 은: '는', 과: '와', 으로: '로' } as const;
		const c = word.charCodeAt(word.length - 1) - 0xac00;
		const has = c >= 0 && c <= 11171 && c % 28 !== 0;
		return has && !(withBatchim === '으로' && c % 28 === 8) ? withBatchim : pairs[withBatchim];
	}
	// '뿌리 공동체' → '뿌리' (표처럼 좁은 칸에 쓸 때)
	short(comm: string): string { return comm.replace(new RegExp(`\\s*(${this.t1}|공동체)$`), ''); }

	// ---- 기본 설정 · 백업 ----
	get churchInfo(): ChurchInfo {
		const c = { ...DEFAULT_CHURCH, ...(this.d.churchInfo ?? {}) };
		return { ...c, name: c.name || auth.churchName || '교회' };
	}
	get certForm(): CertForm { return { ...DEFAULT_CERT, ...(this.d.certForm ?? {}) }; }
	get codes(): Codes { return { ...DEFAULT_CODES, ...(this.d.codes ?? {}) }; }
	get backupCfg(): BackupCfg { return { ...DEFAULT_BACKUP, ...(this.d.backup ?? {}) }; }
	get canSetup(): boolean { return this.isSuper || this.perms.admin; }
	saveSite(part: { churchInfo?: ChurchInfo; certForm?: CertForm; codes?: Codes; backup?: BackupCfg }, what: string) {
		if (!this.canSetup) return;
		for (const [k, v] of Object.entries(part)) (this.d as unknown as Record<string, unknown>)[k] = structuredClone($state.snapshot(v));
		this.log('설정', what);
	}
	societyGender(name: string): 'M' | 'F' | '' { return this.codes.societyGender?.[name] ?? guessGender(name); }
	// 전도회(선교회) 목록 저장. 이름을 바꾼 모임은 교인 카드와 연간 설정(출생 연도)의 이름도 함께 바꿈. 문제가 있으면 안내 문구를 돌려줌
	saveSocieties(rows: { orig: string; name: string; gender: 'M' | 'F' | '' }[], extra: Partial<Codes> = {}): string {
		if (!this.canSetup) return '권한이 없습니다.';
		const names = rows.map((r) => r.name.trim());
		if (names.some((n) => !n)) return `${this.tm} 이름이 빈 칸이 있습니다.`;
		const twice = names.find((n, i) => names.indexOf(n) !== i);
		if (twice) return `'${twice}' 이름이 두 번 있습니다. 이름은 서로 달라야 합니다.`;
		const blank = rows.find((r) => !r.gender);
		if (blank) return `'${blank.name.trim()}'의 구분(남·여)을 골라 주세요.`;
		const renamed = new Map(rows.filter((r) => r.orig && r.orig !== r.name.trim()).map((r) => [r.orig, r.name.trim()]));
		const movers = this.d.people.filter((p) => p.mission_society && renamed.has(p.mission_society));
		if (movers.length && !this.perms.edit) return `교인 ${movers.length}명의 카드도 함께 바꿔야 해서 '수정' 권한이 필요합니다.`;
		if (renamed.size) {
			// 한꺼번에 바꿔야 두 모임의 이름을 맞바꿔도 섞이지 않음
			const swap = <V,>(o: Record<string, V>) => {
				const out: Record<string, V> = {};
				for (const [k, v] of Object.entries(o)) if (!renamed.has(k)) out[k] = v;
				for (const [from, to] of renamed) if (o[from] !== undefined) out[to] = o[from];
				return out;
			};
			const year = new Date().getFullYear();
			const now = this.settingsFor(year);
			if (!this.d.yearSettings?.[year] && Object.keys(now.societies).some((k) => renamed.has(k))) this.d.yearSettings = { ...(this.d.yearSettings ?? {}), [year]: structuredClone($state.snapshot(now)) as YearSettings };
			for (const ys of Object.values(this.d.yearSettings ?? {})) ys.societies = swap(ys.societies);
			for (const p of movers) p.mission_society = renamed.get(p.mission_society!)!;
		}
		const societyGender = Object.fromEntries(rows.map((r) => [r.name.trim(), r.gender as 'M' | 'F']));
		this.saveSite({ codes: { ...this.codes, ...extra, missionSocieties: names, societyGender } }, renamed.size ? `${this.tm} 이름 바꿈: ${[...renamed].map(([a, b]) => `${a} → ${b}`).join(', ')}`.slice(0, 100) : `코드표 저장 (${this.tm} · 심방 구분)`);
		return '';
	}
	// 지금 담임목사 이름 (기본 설정에 적은 이름이 먼저, 없으면 교적의 담임목사)
	get pastorName(): string { return this.churchInfo.pastorName || this.d.people.find((p) => p.clergy_title === '담임목사')?.name || ''; }
	// ---- 연간 설정 ----
	// 저장된 연도 설정이 없으면 가장 최근에 저장한 지난 해 설정을 이어서 씀 (표어·말씀은 비움). 그것도 없으면 기본값
	// 공동체 기준은 지금 공동체 목록에 맞춤 (새로 만든 공동체는 기본 기준, 지운 공동체는 뺌)
	settingsFor(year: number): YearSettings {
		const s = this.d.yearSettings?.[year] ?? this.carriedSettings(year) ?? defaultSettings(year);
		const communities = Object.fromEntries(this.communities.map((c) => [c.name, s.communities[c.name] ?? { from: c.from, to: c.to }]));
		return { ...s, communities };
	}
	private carriedSettings(year: number): YearSettings | null {
		const last = Math.max(...Object.keys(this.d.yearSettings ?? {}).map(Number).filter((y) => y < year));
		const prev = this.d.yearSettings?.[last];
		if (!prev) return null;
		const k = year - last;
		// 전도회는 해마다 출생 연도를 한 해씩 뒤로 (연간 설정의 '지난해 설정 가져오기'와 같은 규칙)
		const societies = Object.fromEntries(Object.entries(prev.societies).map(([n, r]) => [n, { from: r.from > 1900 ? r.from + k : r.from, to: r.to < 2100 ? r.to + k : r.to }]));
		return { ...prev, year, motto: '', verse: '', societies, promoteDate: `${year}${prev.promoteDate.slice(4)}` };
	}
	get ys(): YearSettings { return this.settingsFor(new Date().getFullYear()); }
	saveYearSettings(s: YearSettings) {
		if (!this.isSuper && !this.perms.admin) return;
		this.d.yearSettings = { ...(this.d.yearSettings ?? {}), [s.year]: structuredClone($state.snapshot(s)) as YearSettings };
		if (s.year === new Date().getFullYear()) ageCfg.mode = s.ageMode;
		this.log('설정', `${s.year}년 연간 설정 저장`);
	}
	// 공동체·전도회 기준(출생 연도)과 맞지 않는 교인
	communityMismatch(s = this.ys) {
		return this.d.people.map((p) => ({ p, s: this.summary(p) })).filter(({ p, s: x }) => {
			const r = x.community && s.communities[x.community];
			return !!r && !!p.birth_date && !inRange(+p.birth_date.slice(0, 4), r) && x.memberCert;
		});
	}
	societyMismatch(s = this.ys) {
		return this.d.people.filter((p) => {
			const r = p.mission_society && s.societies[p.mission_society];
			return !!r && !!p.birth_date && !inRange(+p.birth_date.slice(0, 4), r) && this.summary(p).memberCert;
		});
	}
	// 교육부서 이동(진급) 대상: 교인 › (교육부서·청년부) 중 학교 나이 기준과 지금 부서가 다른 사람
	eduMoves(s = this.ys) {
		const EDU = ['영아부', '유치부', '유초등부', '중고등부', '청년부'];
		return this.d.people.map((p) => ({ p, s: this.summary(p) }))
			.filter(({ p, s: x }) => x.memberCert && x.cat1 === '교인' && EDU.includes(x.cat2) && !!p.birth_date)
			.map(({ p, s: x }) => ({ p, from: x.cat2, to: eduDeptFor(+p.birth_date!.slice(0, 4), s) }))
			.filter((m) => m.to && m.to !== m.from) as { p: T.Person; from: string; to: string }[];
	}
	applyEduMoves(list: { p: T.Person; to: string }[]) {
		if (!this.isSuper && !this.perms.admin) return 0;
		const CODE: Record<string, L2Code> = { 장년: 'a', 청년부: 'y', 중고등부: 'h', 유초등부: 'e', 유치부: 'k', 영아부: 'b' };
		let n = 0;
		for (const { p, to } of list) {
			const l3 = (p.category_id?.split('.')[2] ?? 'a') as 'a' | 's' | 'n' | 'l';
			const code = CODE[to];
			if (!code) continue;
			this.updatePerson(p.id, { category_id: catId('m', code, l3), edu_dept: to === '장년' ? null : (to as T.EduDept) });
			n++;
		}
		this.log('설정', `교육부서 이동 ${n}명`);
		return n;
	}

	// ---- 홈페이지 증명서 신청 ----
	// 홈페이지에서 신청하면 certificate_requests 표에 '대기'로 들어오고, 관리자가 승인한 신청만 직인이 들어간 증명서를 낼 수 있습니다.
	get certRequests(): T.CertRequest[] { return this.d.certRequests ?? []; }
	get canApproveCert(): boolean { return this.isSuper || this.perms.admin; }
	decideCertRequest(id: string, approve: boolean) {
		const r = this.d.certRequests?.find((x) => x.id === id);
		if (!r || !this.canApproveCert) return;
		r.status = approve ? '승인' : '반려';
		r.decided_at = now();
		r.decided_by = this.who;
		this.log('증명서 신청', `${approve ? '승인' : '반려'} · ${r.kind} · ${this.person(r.person_id)?.name ?? ''} · ${r.purpose}`);
	}
	private get who(): string { return this.me?.name ?? '알 수 없음'; }
	// 로그인·계정은 raju-auth, 등급은 서버(PHP)가 맡습니다. 여기서는 auth 모듈에 넘기기만 합니다. (접속 기록은 서버가 남김)
	async logout() {
		await sync.flushNow();
		if (sync.hasPending() && !confirm('아직 저장하지 못한 내용이 있습니다. 지금 로그아웃하면 그 내용은 사라집니다. 로그아웃할까요?')) return;
		sync.discard();
		await auth.logout();
		this.unload();
	}
	get users(): T.AppUser[] { return auth.users; }
	get opError(): string { return auth.opError; }
	approveUser(id: string, grade: T.Grade) { return auth.userAction(id, 'approve', { grade }); }
	setUserGrade(id: string, grade: T.Grade) { return auth.userAction(id, 'grade', { grade }); }
	setGradePerm(grade: T.Grade, key: keyof T.Perms, value: boolean) { if (key !== 'visit') return auth.gradeAction(grade, { perm: key, value }); }
	renameGrade(grade: T.Grade, name: string) { if (name.trim()) return auth.gradeAction(grade, { name: name.trim() }); }
	// ---- 조회 ---- (1,000명 규모에서도 빠르도록 사람 번호별 색인을 한 번만 만듦)
	private idx = $derived.by(() => {
		const by = <X>(xs: X[], key: (x: X) => string | null) => {
			const m = new Map<string, X[]>();
			for (const x of xs) { const k = key(x); if (k) { const l = m.get(k); if (l) l.push(x); else m.set(k, [x]); } }
			return m;
		};
		return {
			people: new Map(this.d.people.map((p) => [p.id, p])),
			status: by(this.d.statusEvents, (e) => e.person_id),
			faith: by(this.d.faithEvents, (e) => e.person_id),
			offices: by(this.d.officeTerms, (e) => e.person_id),
			groups: new Map(this.d.personGroups.map((g) => [g.person_id, g])),
			members: new Map(this.d.householdMembers.filter((m) => m.person_id).map((m) => [m.person_id!, m]))
		};
	});
	private static none: never[] = [];
	person(id: string) { return this.idx.people.get(id); }
	statusOf(id: string): T.StatusEvent[] { return this.idx.status.get(id) ?? Registry.none; }
	faithOf(id: string): T.FaithEvent[] { return this.idx.faith.get(id) ?? Registry.none; }
	// 지금 맡은 직분 (모든 교인). 명단·조직·통계는 이것을 씀
	liveTerms = $derived.by(() => [...this.idx.offices.values()].flatMap((l) => liveOffices(l)));
	officesOf(id: string): T.OfficeTerm[] { return this.idx.offices.get(id) ?? Registry.none; }
	groupOf(id: string) { return this.idx.groups.get(id); }
	memberOf(personId: string) { return this.idx.members.get(personId); }
	householdOf(personId: string) {
		const m = this.memberOf(personId);
		return m ? this.d.households.find((h) => h.id === m.household_id) : undefined;
	}
	membersOfHousehold(hid: string) {
		return this.d.householdMembers.filter((m) => m.household_id === hid).sort((a, b) => a.sort_order - b.sort_order);
	}
	// 교인구분: 경로 ['교인','장년','예배출석'] 와 단계별 이름
	categoryOf(p: T.Person) {
		const path = categoryPath(this.d.categories, p.category_id);
		return { path, l1: path[0]?.name ?? '', l2: path[1]?.name ?? '', l3: path[2]?.name ?? '', label: path.map((c) => c.name).join(' › ') };
	}
	childrenOf(parentId: string | null) {
		return this.d.categories.filter((c) => c.parent_id === parentId).sort((a, b) => a.sort_order - b.sort_order);
	}
	groupDef(name: string) { return this.d.smallGroups.find((g) => g.name === name); }
	membersOfGroup(smallGroup: string) {
		return this.d.personGroups.filter((g) => g.small_group === smallGroup).map((g) => this.person(g.person_id)!).filter(Boolean);
	}

	// 카드에 보이는 '지금 값' (이력에서 계산)
	summary(p: T.Person) {
		const events = this.statusOf(p.id);
		const st = currentStatus(events);
		const office = currentOffice(this.officesOf(p.id));
		const g = this.groupOf(p.id);
		const cat = this.categoryOf(p);
		return {
			status: events.length ? st.label : '미등록',
			statusKind: st.status,
			memberCert: st.memberCert,
			faith: currentFaith(this.faithOf(p.id), p),
			office,
			title: office ? officeTitle(office) : '',
			registered: registeredOn(events),
			community: g?.community ?? '',
			smallGroup: g?.small_group ?? '',
			category: cat.label,
			cat1: cat.l1, cat2: cat.l2, cat3: cat.l3
		};
	}

	// ---- 출석 ----
	// 출석은 두 가지가 따로 있습니다.
	//  1) 주일 오전예배 출석: 교적 프로그램 '출석' 화면에서 등록 (attended)
	//  2) 주일 오후 소그룹 모임 출석: 홈페이지 출석부에서 소그룹 인도자가 등록 (groupAttended)
	// 소그룹 모임 출석: 저장된 기록(홈페이지 출석부에서 가져온 것)만 쓴다. 기록이 없으면 출석으로 세지 않는다.
	groupAttended(personId: string, sundayIso: string): boolean {
		return this.d.groupAttendance?.[sundayIso]?.[personId]?.present ?? false;
	}
	// 그 주일에 이 소그룹의 출석을 한 명이라도 기록했는가. 기록이 없는 주일은 '모두 결석'이 아니라 '기록 없음'이라서 출석률 계산에서 뺀다.
	groupRecorded(sundayIso: string, personIds: string[]): boolean {
		const m = this.d.groupAttendance?.[sundayIso];
		return !!m && personIds.some((id) => id in m);
	}
	// 홈페이지 출석부 기록을 받아 저장하는 자리 (교적 화면에서는 직접 입력하지 않음)
	setGroupAttendance(sundayIso: string, personId: string, present: boolean, reason: string | null) {
		const all = { ...(this.d.groupAttendance ?? {}) };
		all[sundayIso] = { ...(all[sundayIso] ?? {}), [personId]: { present, reason } };
		this.d.groupAttendance = all;
		this.save();
	}
	// 주일 오전예배: 입력한 기록만 쓴다. 기록이 없으면 출석으로 세지 않는다.
	// 부서 관리와 연결된 학생은 부서 관리의 출석 기록을 우선한다.
	attended(personId: string, sundayIso: string): boolean {
		return dm.att[sundayIso]?.[personId] ?? this.d.attendance[sundayIso]?.[personId]?.present ?? false;
	}
	// 그 주일에 출석 기록이 하나라도 있는가. 없으면 '기록 없음'이지 모두 결석한 것이 아니다 (장기 결석 알림 등에서 구분)
	hasWorshipRecord(sundayIso: string): boolean {
		const m = this.d.attendance[sundayIso];
		return (!!m && Object.keys(m).length > 0) || Object.keys(dm.att[sundayIso] ?? {}).length > 0;
	}
	attendanceMark(personId: string, sundayIso: string) { return this.d.attendance[sundayIso]?.[personId]; }
	// 그 주일의 출석을 부서 관리에서 적었는가. 그러면 교적에서는 출석을 바꾸지 않는다 (부서 관리 기록이 우선)
	fromDm(personId: string, sundayIso: string): boolean { return dm.att[sundayIso]?.[personId] !== undefined; }
	setAttendance(sundayIso: string, personId: string, present: boolean, reason: string | null) {
		if (!this.d.attendance[sundayIso]) this.d.attendance[sundayIso] = {};
		this.d.attendance[sundayIso][personId] = { present, reason };
		this.save();
	}
	// 주일 오전예배 출석 명단(대시보드 출석률의 기준): 재적 교인 중 소그룹에 속한 사람 + 소그룹이 없는 장년·새가족
	worshipRoster(): T.Person[] {
		return this.d.people.filter((p) => { const s = this.summary(p); return s.memberCert && (!!s.smallGroup || s.cat2 === '장년' || s.cat2 === '새가족'); });
	}
	// 주일 오전예배 전체 출석 인원: 직접 입력한 값, 없으면 명단에서 체크한 인원
	worshipTotal(sundayIso: string, checked: number): number {
		return this.d.worshipTotals?.[sundayIso] ?? checked;
	}
	worshipTotalSaved(sundayIso: string): number | undefined { return this.d.worshipTotals?.[sundayIso]; }
	setWorshipTotal(sundayIso: string, n: number | null) {
		const m = { ...(this.d.worshipTotals ?? {}) };
		if (n === null) delete m[sundayIso]; else m[sundayIso] = n;
		this.d.worshipTotals = m;
		this.log('주일 출석 인원 입력', `${sundayIso} ${n ?? '지움'}`);
	}

	// ---- 검색 (대시보드 검색창: 무엇이든) ----
	// 교인 한 사람에 대해 '무엇이든' 찾을 글 (대시보드 통합 검색 · 교인 목록 기본 검색이 함께 씀)
	personHay(p: T.Person): string {
		const s = this.summary(p);
		const hh = this.householdOf(p.id);
		return [p.name, p.name_note, p.phone, p.address1, p.address2, hh?.address, hh?.no, p.occupation, p.workplace, p.car_number, p.note, p.previous_church, p.reg_no, p.email, s.title, s.status, s.faith,
			s.community, s.smallGroup, s.category, p.mission_society, p.edu_dept, p.clergy_title, p.guide_name, p.gender === 'M' ? '남' : p.gender === 'F' ? '여' : ''].filter(Boolean).join(' ').toLowerCase();
	}
	// 낱말을 띄어 쓰면 모두 들어 있는 사람만 (숫자 3자리 이상은 전화·차량 번호처럼 숫자만 비교)
	matcher(q: string): ((hay: string) => boolean) | null {
		const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
		if (!terms.length) return null;
		const digits = (s: string) => s.replace(/\D/g, '');
		return (hay: string) => terms.every((t) => hay.includes(t) || (digits(t).length >= 3 && digits(hay).includes(digits(t))));
	}
	search(q: string) {
		const empty = { people: [] as T.Person[], groups: [] as T.SmallGroup[], households: [] as T.Household[], visits: [] as T.Visit[], notes: [] as { p: T.Person; body: string; kind: string }[], orgs: [] as T.OrgUnit[], total: 0 };
		const hit = this.matcher(q);
		if (!hit) return empty;
		const people: T.Person[] = [];
		let total = 0;
		for (const p of this.d.people) {
			if (hit(this.personHay(p))) { total++; if (people.length < 8) people.push(p); }
		}
		const groups = this.d.smallGroups.filter((g) => hit(`${g.community} ${g.name} ${g.place ?? ''} ${this.person(g.leader_id ?? '')?.name ?? ''}`.toLowerCase())).slice(0, 6);
		const households = this.d.households.filter((h) => hit(`${h.no} ${h.address ?? ''} ${h.home_phone ?? ''}`.toLowerCase())).slice(0, 5);
		const visits = this.perms.visit ? this.d.visits.filter((v) => hit(`${v.content} ${v.kind} ${v.pastor} ${v.scripture ?? ''} ${v.follow_up ?? ''} ${this.person(v.person_id)?.name ?? ''}`.toLowerCase())).slice(0, 5) : [];
		const notes: { p: T.Person; body: string; kind: string }[] = [];
		for (const n of this.d.notes) if (hit(n.body.toLowerCase())) { const p = this.person(n.person_id); if (p) notes.push({ p, body: n.body, kind: '담당자 메모' }); if (notes.length >= 4) break; }
		// 인도자 특이사항은 건강 등 민감한 내용이 있어 심방 권한자만
		if (this.perms.visit) for (const n of this.d.groupNotes) if (notes.length < 6 && hit(`${n.body} ${n.small_group}`.toLowerCase())) { const p = n.person_id ? this.person(n.person_id) : undefined; if (p) notes.push({ p, body: n.body, kind: `${this.tl} 특이사항 · ${n.small_group}` }); }
		const orgs = this.d.orgUnits.filter((o) => hit(o.name.toLowerCase())).slice(0, 5);
		return { people, groups, households, visits, notes, orgs, total };
	}

	// ---- 캘린더 (달 단위) ----
	// 음력 생일은 그해의 양력 날짜로 바꿔서 보여 줌 (lunar.ts)
	calendarItems(year: number, month: number, kinds: Set<string>): CalItem[] {
		const out: CalItem[] = [];
		const mm = String(month).padStart(2, '0');
		const last = new Date(year, month, 0).getDate();
		const nameOf = (id: string | null | undefined) => (id ? this.person(id)?.name ?? '' : '');
		if (kinds.has('생일')) {
			for (const p of this.d.people) {
				if (!this.statusOf(p.id).length) continue;
				const s = this.summary(p);
				if (!s.memberCert) continue;
				if (p.birth_date) for (const b of birthdaysIn(p.birth_date, p.birth_lunar, year)) if (b.date.slice(5, 7) === mm)
					out.push({ date: b.date, kind: '생일', title: `${p.name}${s.title ? ' ' + s.title : ''}`, sub: p.birth_lunar ? `음력 생일 (${+p.birth_date.slice(5, 7)}월 ${+p.birth_date.slice(8)}일)` : '양력 생일', person_id: p.id, href: `/${p.id}` });
			}
		}
		const monthStart = `${year}-${mm}-01`, monthEnd = `${year}-${mm}-${String(last).padStart(2, '0')}`;
		// 한국 공휴일 (계산값, 저장하지 않음). 성탄절은 교회 절기로도 나오므로 공휴일 줄은 빼고 날짜만 빨갛게
		if (kinds.has('공휴일'))
			for (const h of koreanHolidays(year)) if (h.date >= monthStart && h.date <= monthEnd && h.title !== '성탄절') out.push({ date: h.date, kind: '공휴일', title: h.title.replace(/ · 성탄절|성탄절 · /, '') });
		for (const e of this.d.events) {
			if (!kinds.has(e.kind)) continue;
			const end = e.end_date ?? e.date;
			if (end < monthStart || e.date > monthEnd) continue;
			const who = nameOf(e.person_id);
			out.push({ date: e.date, end_date: e.end_date, kind: e.kind, title: who ? `${who} ${e.title}` : e.title, sub: e.note ?? undefined, event_id: e.id, person_id: e.person_id, href: e.person_id ? `/${e.person_id}` : undefined });
		}
		// 달력의 심방 계획(이름·날짜)은 모든 회원에게 보임. 심방 내용은 A 등급만 (심방 메뉴·교적 카드)
		if (kinds.has('심방 계획')) {
			for (const v of this.d.visits) {
				if (v.visit_date < monthStart || v.visit_date > monthEnd) continue;
				const g = this.groupOf(v.person_id);
				out.push({ date: v.visit_date, kind: '심방 계획', title: `${nameOf(v.person_id)} ${v.kind} 심방`, sub: `${v.method} · ${v.pastor}${g ? ' · ' + g.community : ''}`, person_id: v.person_id, href: `/${v.person_id}` });
			}
		}
		return out;
	}

	// 세례식 대상: 학습을 받고 아직 세례(입교)를 받지 않은 재적 교인
	baptismCandidates() {
		return this.d.people
			.map((p) => ({ p, s: this.summary(p) }))
			.filter(({ s }) => s.memberCert && s.faith === '학습교인');
	}

	// ---- 기록 ----
	log(action: string, target: string) {
		this.d.accessLog.unshift({ id: uid(), at: now(), who: this.who, action, target });
		if (this.d.accessLog.length > 500) this.d.accessLog.length = 500;
		this.save();
	}

	updatePerson(id: string, patch: Partial<T.Person>) {
		const p = this.person(id);
		if (!p) return;
		for (const [k, v] of Object.entries(patch)) {
			const before = (p as any)[k];
			if (fmt(before) === fmt(v)) continue;
			if (k === 'photo') this.d.changeLog.unshift({ id: uid(), person_id: id, at: now(), by: this.who, field: '사진', before: before ? '(있음)' : null, after: v ? '(변경)' : null });
			else if (k === 'category_id') this.d.changeLog.unshift({ id: uid(), person_id: id, at: now(), by: this.who, field: '교인구분', before: this.catLabel(before), after: this.catLabel(v as string | null) });
			else this.d.changeLog.unshift({ id: uid(), person_id: id, at: now(), by: this.who, field: k, before: fmt(before), after: fmt(v) });
			(p as any)[k] = v;
		}
		this.log('수정', p.name);
	}
	private catLabel(id: string | null) { return categoryPath(this.d.categories, id).map((c) => c.name).join(' › ') || null; }

	private change(person_id: string, field: string, after: string) {
		this.d.changeLog.unshift({ id: uid(), person_id, at: now(), by: this.who, field, before: null, after });
	}
	addStatus(e: Omit<T.StatusEvent, 'id'>) {
		this.withStatus(e.person_id, () => { this.d.statusEvents.push({ ...e, id: uid() }); });
		this.change(e.person_id, '재적 이력', `${e.kind} ${e.event_date ?? '(날짜 미상)'}`);
		this.log('수정', this.person(e.person_id)?.name ?? '');
	}
	// 재적 이력을 바꾼 뒤, 지금 상태를 정하는 기록이 달라졌을 때만 교인구분을 맞춤 (지난 기록을 채워 넣을 때는 그대로)
	private withStatus(person_id: string, change: () => void) {
		const last = () => { const e = latestStatus(this.d.statusEvents.filter((x) => x.person_id === person_id)); return e && { id: e.id, kind: e.kind }; };
		const before = last();
		change();
		const after = last();
		if (after && (after.id !== before?.id || after.kind !== before?.kind)) this.syncCategory(person_id, after.kind);
	}
	// ---- 이력 고치기·지우기: 잘못 넣은 기록을 바로잡을 때. 바꾸기 전후 내용은 변경 이력에 남음 ----
	private histText(t: HistTable, r: HistRow): string {
		const x = r as unknown as Record<string, string | boolean | null | undefined>;
		const day = (k: string) => String(x[k] ?? '날짜 미상');
		const parts = t === 'statusEvents' ? [x.kind, day('event_date'), x.reason, x.church]
			: t === 'faithEvents' ? [x.kind, day('event_date'), x.church, x.officiant]
			: t === 'officeTerms' ? [x.office, x.rank_status, day('start_date'), x.end_date && `~ ${x.end_date}`, x.church]
			: t === 'affiliations' ? [x.org, x.role, day('start_date'), x.end_date && `~ ${x.end_date}`]
			: t === 'educationRecords' ? [this.d.educationCourses.find((c) => c.id === x.course_id)?.name, day('start_date'), x.completed ? `수료 ${day('end_date')}` : '진행 중', x.instructor]
			: t === 'consents' ? [x.kind, day('consent_date'), x.method, x.guardian_name && `보호자 ${x.guardian_name}`]
			: [String(x.body ?? '').slice(0, 60)];
		return parts.filter(Boolean).join(' · ');
	}
	updateRecord<K extends HistTable>(t: K, id: string, patch: Partial<Data[K][number]>) {
		const r = (this.d[t] as HistRow[]).find((x) => x.id === id);
		if (!r || !this.perms.edit) return;
		const before = this.histText(t, r);
		const edit = () => { Object.assign(r, patch); };
		if (t === 'statusEvents') this.withStatus(r.person_id, edit); else edit();
		const after = this.histText(t, r);
		if (before !== after) this.d.changeLog.unshift({ id: uid(), person_id: r.person_id, at: now(), by: this.who, field: `${HIST_NAME[t]} 수정`, before, after });
		this.log('수정', this.person(r.person_id)?.name ?? '');
	}
	removeRecord(t: HistTable, id: string) {
		const r = (this.d[t] as HistRow[]).find((x) => x.id === id);
		if (!r || !this.perms.edit) return;
		const pid = r.person_id;
		const before = this.histText(t, r);
		const drop = () => { (this.d as unknown as Record<string, HistRow[]>)[t] = (this.d[t] as HistRow[]).filter((x) => x.id !== id); };
		if (t === 'statusEvents') this.withStatus(pid, drop); else drop();
		this.d.changeLog.unshift({ id: uid(), person_id: pid, at: now(), by: this.who, field: `${HIST_NAME[t]} 삭제`, before, after: null });
		this.log('수정', this.person(pid)?.name ?? '');
	}
	// 재적 이력이 기준: 이력을 남기면 교인구분 1단계를 자동으로 맞춤
	//  별세 → 별세, 전출 → 이사/이민, 제적·보관 → 보관, 보류 → 3단계 '불출석', 등록·전입·복적 → 교인(장년·예배출석)
	// 서버에서는 교인구분 중 'm'·'o'·'dead'·'move'·'keep'·'m.a.a' 를 지우지 못하게 막아 둡니다.
	private syncCategory(person_id: string, kind: T.StatusKind) {
		const p = this.person(person_id);
		if (!p) return;
		const cur = p.category_id ?? '';
		const gone: Partial<Record<T.StatusKind, string>> = { 별세: 'dead', 전출: 'move', 제적: 'keep', 보관: 'keep' };
		let next = cur;
		if (gone[kind]) next = gone[kind]!;
		else if (kind === '보류' && cur.startsWith('m.')) next = fixCat(cur.replace(/\.[asnl]$/, '.n'))!; // 장년이 아니면 장기결석자
		else if (kind === '등록' || kind === '전입' || kind === '복적') {
			if (cur === 'o') next = 'm.n.a'; // 미등록/타교인이 등록하면 교인 › 새가족 › 예배출석
			else if (!cur.startsWith('m.')) next = 'm.a.a';
		}
		if (next !== cur && this.d.categories.some((c) => c.id === next)) {
			this.d.changeLog.unshift({ id: uid(), person_id, at: now(), by: this.who, field: '교인구분(자동)', before: this.catLabel(cur || null), after: this.catLabel(next) });
			p.category_id = next;
		}
	}

	// 동명이인 구분: 같은 이름이 둘 이상이면 등록 순서대로 A, B, C … 를 붙임 (이미 붙은 글자는 그대로 둠)
	assignNameNotes(name: string) {
		const same = this.d.people.filter((p) => p.name === name);
		if (same.length < 2) return;
		const order = (p: T.Person) => registeredOn(this.statusOf(p.id)) ?? '9999';
		const used = new Set(same.map((p) => p.name_note).filter(Boolean));
		const letters = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).filter((l) => !used.has(l));
		for (const p of [...same].sort((a, b) => order(a).localeCompare(order(b)))) {
			if (!p.name_note) { p.name_note = letters.shift() ?? null; }
		}
	}
	nextNameNote(name: string): string | null {
		const same = this.d.people.filter((p) => p.name === name.trim());
		if (!same.length) return null;
		const used = new Set(same.map((p) => p.name_note).filter(Boolean));
		// 지금 글자가 없는 기존 교인들이 먼저 글자를 받고, 새로 등록하는 사람은 그 다음 글자
		const free = Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).filter((l) => !used.has(l));
		return free[same.filter((p) => !p.name_note).length] ?? null;
	}

	addFaith(e: Omit<T.FaithEvent, 'id'>) {
		this.d.faithEvents.push({ ...e, id: uid() });
		this.change(e.person_id, '신급 이력', `${e.kind} ${e.event_date ?? '(날짜 미상)'}`);
		this.log('수정', this.person(e.person_id)?.name ?? '');
	}
	addOffice(e: Omit<T.OfficeTerm, 'id'>) {
		// 같은 직분의 앞선 기록은 새 기록이 시작하는 날로 마침 (시무 → 은퇴). 날짜를 모르면 그대로 두어도 나중 기록이 지금 값이 됨
		if (e.start_date) for (const t of this.d.officeTerms)
			if (t.person_id === e.person_id && t.office === e.office && !t.end_date && t.rank_status !== '사임' && (t.start_date ?? '') <= e.start_date) t.end_date = e.start_date;
		this.d.officeTerms.push({ ...e, id: uid() });
		this.change(e.person_id, '직분 이력', `${e.office} ${e.rank_status} ${e.start_date ?? '(날짜 미상)'}${e.church ? ` · ${e.church}` : ''}`);
		this.log('수정', this.person(e.person_id)?.name ?? '');
	}
	// ---- 일괄 수정: 교인 목록에서 고른 여러 사람을 한 번에 ----
	// 사람마다 변경 이력은 그대로 남기고, 저장과 접속기록은 한 번만. 바뀐 사람 수를 돌려줌
	bulkEdit(ids: string[], op: BulkOp): number {
		if (!this.isSuper) return 0; // 일괄 수정은 최고관리자만 (서버에서도 같은 확인)
		const today = todayIso();
		let n = 0;
		for (const id of ids) {
			const p = this.person(id);
			if (!p) continue;
			if (op.kind === 'category') {
				if (p.category_id === op.category_id) continue;
				this.d.changeLog.unshift({ id: uid(), person_id: id, at: now(), by: this.who, field: '교인구분(일괄)', before: this.catLabel(p.category_id), after: this.catLabel(op.category_id) });
				p.category_id = op.category_id;
			} else if (op.kind === 'faith') {
				// 같은 신급 기록이 이미 있으면 건너뜀
				if (this.d.faithEvents.some((e) => e.person_id === id && e.kind === op.faith)) continue;
				this.d.faithEvents.push({ id: uid(), person_id: id, kind: op.faith, event_date: op.date, church: null, officiant: null, note: null });
				this.change(id, '신급 이력(일괄)', `${op.faith} ${op.date ?? '(날짜 미상)'}`);
			} else if (op.kind === 'office') {
				const { rank_status, clergy } = parseRank(op.rank);
				const live = this.d.officeTerms.filter((t) => t.person_id === id && !t.end_date);
				if (live.some((t) => t.office === op.office && t.rank_status === rank_status)) continue;
				// 지금 직분은 새 직분 시작일(없으면 오늘)로 마침 처리
				for (const t of live) if (op.endOld || t.office === op.office) t.end_date = op.date ?? today;
				this.d.officeTerms.push({ id: uid(), person_id: id, office: op.office, rank_status, start_date: op.date, end_date: null, church: null, note: null });
				if (op.office === '목사' || op.office === '전도사') p.clergy_title = clergy;
				this.change(id, '직분 이력(일괄)', `${op.office} ${clergy ?? rank_status} ${op.date ?? '(날짜 미상)'}`);
			} else {
				const cur = this.groupOf(id);
				if ((cur?.community ?? '') === op.community && (cur?.small_group ?? '') === op.small_group) continue;
				const before = cur ? `${cur.community} › ${cur.small_group}` : null;
				if (!op.community || !op.small_group) this.d.personGroups = this.d.personGroups.filter((g) => g.person_id !== id);
				else if (cur) { cur.community = op.community; cur.small_group = op.small_group; }
				else this.d.personGroups.push({ person_id: id, community: op.community, small_group: op.small_group });
				this.d.changeLog.unshift({ id: uid(), person_id: id, at: now(), by: this.who, field: '소그룹(일괄)', before, after: op.community && op.small_group ? `${op.community} › ${op.small_group}` : null });
			}
			n++;
		}
		const what = op.kind === 'category' ? `교인구분 → ${this.catLabel(op.category_id)}` : op.kind === 'faith' ? `신급 → ${op.faith}` : op.kind === 'office' ? `직분 → ${op.office} ${op.rank}` : `소그룹 → ${op.small_group ? `${op.community} › ${op.small_group}` : '소속 없음'}`;
		this.log('일괄 수정', `${what} · ${n}명 (선택 ${ids.length}명)`);
		return n;
	}
	// ---- 문자 자주 쓰는 문구 ----
	get smsTemplates(): SmsTemplate[] { return this.d.smsTemplates ?? defaultSmsTemplates(this.churchInfo.name); }
	saveSmsTemplate(t: { id?: string; title: string; body: string }): string {
		const list = [...this.smsTemplates];
		const title = t.title.trim() || '이름 없는 문구';
		const i = t.id ? list.findIndex((x) => x.id === t.id) : -1;
		const id = i >= 0 ? list[i].id : uid();
		if (i >= 0) list[i] = { id, title, body: t.body };
		else list.push({ id, title, body: t.body });
		this.d.smsTemplates = list;
		this.save();
		return id;
	}
	deleteSmsTemplate(id: string) {
		this.d.smsTemplates = this.smsTemplates.filter((x) => x.id !== id);
		this.save();
	}
	addNote(person_id: string, body: string) {
		this.d.notes.unshift({ id: uid(), person_id, body, author: this.who, created_at: today() });
		this.change(person_id, '담당자 메모', body.slice(0, 30));
		this.save();
	}
	addConsent(c: Omit<T.Consent, 'id'>) {
		this.d.consents.push({ ...c, id: uid() });
		this.change(c.person_id, '동의 기록', c.kind);
		this.save();
	}
	revokeConsent(id: string) {
		const c = this.d.consents.find((x) => x.id === id);
		if (c) {
			c.revoked_on = today();
			this.change(c.person_id, '동의 철회', c.kind);
			this.save();
		}
	}
	// 심방 내용에서 뽑은 일정의 '누구'를 세대 안에서 찾기.
	// 이름(민준 → 김민준)이나 '자녀·아들·딸'(해당 자녀가 한 명일 때)로 찾으면 그 교인의 일정으로,
	// 못 찾으면 심방받은 본인의 일정으로 넣고 제목에 적힌 말을 붙임 (예: 홍길동 · 자녀 입대)
	resolveCare(personId: string, list: CareEvent[]): (CareEvent & { person_id: string; label: string })[] {
		const self = this.person(personId);
		const hh = this.householdOf(personId);
		const fam = hh ? this.membersOfHousehold(hh.id).filter((m) => m.person_id !== personId) : [];
		const famName = (m: T.HouseholdMember) => (m.person_id ? this.person(m.person_id)?.name ?? m.name : m.name);
		const pick = (who: string): T.HouseholdMember | undefined => {
			const byName = fam.filter((m) => { const n = famName(m); return n === who || (n.length >= 3 && n.slice(1) === who); });
			if (byName.length === 1) return byName[0];
			const kids = fam.filter((m) => m.relation === '자녀' || m.relation === '손자녀');
			const g = (m: T.HouseholdMember) => (m.person_id ? this.person(m.person_id)?.gender : null);
			const myRel = hh ? this.membersOfHousehold(hh.id).find((m) => m.person_id === personId)?.relation : undefined;
			if (/아내|남편|배우자/.test(who)) { const sp = fam.filter((m) => (myRel === '배우자' ? m.relation === '본인' : m.relation === '배우자')); return sp.length === 1 ? sp[0] : undefined; }
			const pool = /아들|손자/.test(who) ? kids.filter((m) => g(m) === 'M') : /딸|손녀/.test(who) ? kids.filter((m) => g(m) === 'F') : /자녀|막내|손주/.test(who) ? kids : [];
			return pool.length === 1 ? pool[0] : undefined;
		};
		return list.map((c) => {
			const m = c.who ? pick(c.who) : undefined;
			if (m?.person_id) return { ...c, person_id: m.person_id, label: `${famName(m)} ${c.title}` };
			const title = c.who ? `${m ? famName(m) : c.who} ${c.title}` : c.title;
			return { ...c, title, person_id: personId, label: `${self?.name ?? ''} ${title}` };
		});
	}
	// 심방 기록. 내용·후속 조치에 '22일 입원, 23일 수술'처럼 날짜가 적힌 일은 캘린더 '성도' 일정으로 자동 등록하고, 등록한 일정을 돌려줌
	addVisit(v: Omit<T.Visit, 'id'>) {
		this.d.visits.unshift({ ...v, id: uid() });
		this.log('심방 기록', this.person(v.person_id)?.name ?? '');
		return this.addCareEvents(v);
	}
	// 심방 수정: 고친 내용에 맞춰 자동 등록했던 성도 일정도 빼거나 새로 넣고, 새로 넣은 일정을 돌려줌
	updateVisit(id: string, patch: Omit<T.Visit, 'id'>) {
		const v = this.d.visits.find((x) => x.id === id);
		if (!v) return [];
		const old = this.careEventsFrom(v);
		Object.assign(v, patch);
		this.log('심방 수정', `${this.person(v.person_id)?.name ?? ''} ${v.visit_date}`);
		const next = this.careOf(v);
		const same = (e: T.ChurchEvent) => next.some((c) => c.person_id === e.person_id && c.date === e.date && c.title === e.title);
		for (const e of old) if (same(e)) e.note = this.careNote(v);
		this.dropCareEvents(old.filter((e) => !same(e)), id);
		return this.addCareEvents(v);
	}
	// 심방 삭제: 이 기록에서 자동 등록했던 성도 일정도 함께 지우고, 지운 일정 수를 돌려줌
	removeVisit(id: string) {
		const v = this.d.visits.find((x) => x.id === id);
		if (!v) return 0;
		const old = this.careEventsFrom(v);
		this.d.visits = this.d.visits.filter((x) => x.id !== id);
		this.log('심방 삭제', `${this.person(v.person_id)?.name ?? ''} ${v.visit_date}`);
		return this.dropCareEvents(old, id);
	}
	private careOf(v: Omit<T.Visit, 'id'>) {
		return this.resolveCare(v.person_id, extractCareEvents(`${v.content}\n${v.follow_up ?? ''}`, v.visit_date));
	}
	private careNote(v: Omit<T.Visit, 'id'>) {
		return `${this.person(v.person_id)?.name ?? ''} 심방 기록에서 자동 등록 (${v.visit_date})`;
	}
	// 이 심방 기록에서 자동 등록된 일정. 달력에서 날짜·제목을 손으로 고친 일정은 여기에 들지 않아 그대로 남음
	careEventsFrom(v: Omit<T.Visit, 'id'>) {
		const note = this.careNote(v);
		const list = this.careOf(v);
		return this.d.events.filter((e) => e.kind === '성도' && e.note === note && list.some((c) => c.person_id === e.person_id && c.date === e.date && c.title === e.title));
	}
	private addCareEvents(v: Omit<T.Visit, 'id'>) {
		const found = this.careOf(v)
			.filter((c) => !this.d.events.some((e) => e.kind === '성도' && e.person_id === c.person_id && e.date === c.date && e.title === c.title));
		for (const c of found) this.d.events.push({ id: uid(), kind: '성도', date: c.date, end_date: c.end_date, title: c.title, person_id: c.person_id, note: this.careNote(v) });
		if (found.length) this.log('일정 등록', `성도 일정 ${found.map((c) => `${c.date.slice(5)} ${c.label}`).join(', ')}`);
		return found;
	}
	// 다른 심방 기록에도 같은 일이 적혀 있으면 일정을 남김
	private dropCareEvents(list: T.ChurchEvent[], visitId: string) {
		const others = this.d.visits.filter((x) => x.id !== visitId && list.some((e) => x.visit_date <= e.date));
		const kept = others.flatMap((x) => this.careOf(x));
		const gone = new Set(list.filter((e) => !kept.some((c) => c.person_id === e.person_id && c.date === e.date && c.title === e.title)).map((e) => e.id));
		if (!gone.size) return 0;
		this.d.events = this.d.events.filter((e) => !gone.has(e.id));
		this.log('일정 삭제', `심방 기록에서 자동 등록한 성도 일정 ${gone.size}건`);
		return gone.size;
	}
	// 캘린더 일정 (교회 절기 · 사역 일정 · 성례 일정)
	// events 표에 저장. 수정 권한이 있는 회원만 등록·수정·삭제
	addEvent(e: Omit<T.ChurchEvent, 'id'>) {
		this.d.events.push({ ...e, id: uid() });
		this.log('일정 등록', `${e.date} ${e.title}`);
	}
	// 연간 계획 엑셀에서 여러 건을 한꺼번에 등록
	addEvents(list: Omit<T.ChurchEvent, 'id'>[]) {
		for (const e of list) this.d.events.push({ ...e, id: uid() });
		this.log('일정 등록', `연간 계획 엑셀 ${list.length}건`);
	}
	updateEvent(id: string, patch: Partial<Omit<T.ChurchEvent, 'id'>>) {
		const e = this.d.events.find((x) => x.id === id);
		if (!e) return;
		Object.assign(e, patch);
		this.log('일정 수정', `${e.date} ${e.title}`);
	}
	removeEvent(id: string) {
		const e = this.d.events.find((x) => x.id === id);
		if (!e) return;
		this.d.events = this.d.events.filter((x) => x.id !== id);
		this.log('일정 삭제', `${e.date} ${e.title}`);
	}
	addAffiliation(a: Omit<T.Affiliation, 'id'>) {
		this.d.affiliations.push({ ...a, id: uid() });
		this.save();
	}
	endAffiliation(id: string) {
		const a = this.d.affiliations.find((x) => x.id === id);
		if (a) { a.end_date = today(); this.save(); }
	}
	addEducation(r: Omit<T.EducationRecord, 'id'>) {
		this.d.educationRecords.push({ ...r, id: uid() });
		this.change(r.person_id, '교육', `${this.d.educationCourses.find((c) => c.id === r.course_id)?.name ?? ''} ${r.completed ? '수료' : '시작'}`);
		this.save();
	}
	// 새가족 교육 과정의 번호. 과정이 하나도 없으면(새로 설치한 교회) 만들어 줌
	newcomerCourseId(create = false): string {
		const list = this.d.educationCourses;
		const c = list.find((x) => x.name.includes('새가족')) ?? list[0];
		if (c || !create) return c?.id ?? '';
		const id = uid();
		this.d.educationCourses.push({ id, name: '새가족 교육' });
		return id;
	}
	completeEducation(id: string, date: string) {
		const r = this.d.educationRecords.find((x) => x.id === id);
		if (r) {
			r.completed = true; r.end_date = date;
			if (r.note === '진행 중') r.note = null; // 자동으로 붙인 말만 뺌
			this.change(r.person_id, '교육', `${this.d.educationCourses.find((c) => c.id === r.course_id)?.name ?? '교육'} 수료`);
			this.save();
		}
	}
	addGroupNote(n: Omit<T.GroupNote, 'id'>) {
		this.d.groupNotes.unshift({ ...n, id: uid() });
		this.save();
	}

	// ---- 관리자 설정 ----
	renameCategory(id: string, name: string) {
		const c = this.d.categories.find((x) => x.id === id);
		if (c && name.trim()) { c.name = name.trim(); this.save(); }
	}
	addCategory(parent_id: string | null, name: string) {
		const depth = categoryPath(this.d.categories, parent_id).length;
		if (depth >= MAX_CATEGORY_DEPTH || !name.trim()) return false;
		const order = this.childrenOf(parent_id).length + 1;
		this.d.categories.push({ id: uid(), parent_id, name: name.trim(), sort_order: order });
		this.save();
		return true;
	}
	// 같은 단계 안에서 순서 바꾸기: id 를 형제 목록의 index 자리로 옮기고 순번을 1부터 다시 매김
	moveCategory(id: string, index: number) {
		const c = this.d.categories.find((x) => x.id === id);
		if (!c) return;
		const sibs = this.childrenOf(c.parent_id).filter((x) => x.id !== id);
		sibs.splice(Math.max(0, Math.min(index, sibs.length)), 0, c);
		sibs.forEach((x, i) => (x.sort_order = i + 1));
		this.save();
	}
	categoryUsage(id: string) {
		const ids = new Set<string>([id]);
		let grew = true;
		while (grew) { grew = false; for (const c of this.d.categories) if (c.parent_id && ids.has(c.parent_id) && !ids.has(c.id)) { ids.add(c.id); grew = true; } }
		return { ids, count: this.d.people.filter((p) => p.category_id && ids.has(p.category_id)).length };
	}
	deleteCategory(id: string) {
		const u = this.categoryUsage(id);
		if (u.count) return false;
		this.d.categories = this.d.categories.filter((c) => !u.ids.has(c.id));
		this.save();
		return true;
	}
	// 공동체의 소그룹 (설정에서 바꾼 순서·이름 그대로)
	groupsIn(community: string) {
		return this.d.smallGroups.filter((g) => g.community === community).sort((a, b) => a.sort_order - b.sort_order);
	}
	groupMemberCount(name: string) { return this.d.personGroups.filter((g) => g.small_group === name).length; }
	// 소그룹 추가: 같은 이름이 있으면 false
	addSmallGroup(community: string, name: string, place: string | null, leader_id: string | null): string | null {
		name = name.trim();
		if (!community || !name) return '공동체와 소그룹 이름을 넣어 주세요.';
		if (this.d.smallGroups.some((g) => g.name === name)) return `'${name}' 소그룹이 이미 있습니다.`;
		const order = Math.max(0, ...this.groupsIn(community).filter((g) => !g.care).map((g) => g.sort_order)) + 1;
		// 자녀돌봄 편성은 늘 맨 아래에 두도록 뒤로 밀어 줌
		for (const g of this.groupsIn(community)) if (g.care && g.sort_order >= order) g.sort_order++;
		this.d.smallGroups.push({ id: uid(), community, name, place: place?.trim() || null, leader_id, care: false, sort_order: order });
		this.log('소그룹 추가', `${community} › ${name}`);
		return null;
	}
	// 소그룹 수정: 이름·공동체가 바뀌면 소속 교인·인도자 특이사항도 같이 바꿈
	editSmallGroup(id: string, patch: { name: string; community: string; place: string | null; leader_id: string | null }): string | null {
		const g = this.d.smallGroups.find((x) => x.id === id);
		if (!g) return '소그룹을 찾을 수 없습니다.';
		const name = patch.name.trim();
		if (!name) return '소그룹 이름을 넣어 주세요.';
		if (name !== g.name && this.d.smallGroups.some((x) => x.name === name)) return `'${name}' 소그룹이 이미 있습니다.`;
		const old = g.name;
		if (patch.community !== g.community) g.sort_order = Math.max(0, ...this.groupsIn(patch.community).map((x) => x.sort_order)) + 1;
		for (const pg of this.d.personGroups) if (pg.small_group === old) { pg.small_group = name; pg.community = patch.community; }
		for (const n of this.d.groupNotes) if (n.small_group === old) n.small_group = name;
		Object.assign(g, { name, community: patch.community, place: patch.place?.trim() || null, leader_id: patch.leader_id });
		this.log('소그룹 수정', old === name ? name : `${old} → ${name}`);
		return null;
	}
	// 소그룹 삭제: 소속 교인이 있으면 지우지 않음
	deleteSmallGroup(id: string): string | null {
		const g = this.d.smallGroups.find((x) => x.id === id);
		if (!g) return null;
		const n = this.groupMemberCount(g.name);
		if (n) return `'${g.name}'에 소속 교인 ${n}명이 있어 지울 수 없습니다. 먼저 교인들을 다른 소그룹으로 옮겨 주세요.`;
		this.d.smallGroups = this.d.smallGroups.filter((x) => x.id !== id);
		this.log('소그룹 삭제', `${g.community} › ${g.name}`);
		return null;
	}
	// 소속 기록이 부서를 이름으로 가리키므로, 같은 이름의 부서는 둘 수 없다 (다른 위원회 밑이라도 마찬가지). 문제가 있으면 안내 문장을 돌려준다.
	orgNameTaken(name: string, exceptId?: string): boolean {
		const n = name.trim();
		return this.d.orgUnits.some((o) => o.name === n && o.id !== exceptId);
	}
	addOrgUnit(parent_id: string | null, name: string): string | null {
		if (!name.trim()) return null;
		if (this.orgNameTaken(name)) return `'${name.trim()}' 이름의 부서가 이미 있습니다. 다른 이름을 써 주세요. (예: 위원회 이름을 앞에 붙여 '교육 회계')`;
		this.d.orgUnits.push({ id: uid(), parent_id, name: name.trim(), sort_order: this.d.orgUnits.filter((o) => o.parent_id === parent_id).length + 1, leader_id: null, staff_ids: [] });
		this.save();
		return null;
	}
	renameOrgUnit(id: string, name: string): string | null {
		const o = this.d.orgUnits.find((x) => x.id === id);
		if (o && name.trim() && name.trim() !== o.name && this.orgNameTaken(name, id)) return `'${name.trim()}' 이름의 부서가 이미 있습니다. 다른 이름을 써 주세요.`;
		if (o && name.trim()) {
			// 소속 기록의 이름도 함께 바꿈
			for (const a of this.d.affiliations) if (a.org === o.name) a.org = name.trim();
			o.name = name.trim();
			this.save();
		}
		return null;
	}
	setOrgLeader(id: string, leader_id: string | null) {
		const o = this.d.orgUnits.find((x) => x.id === id);
		if (o) { o.leader_id = leader_id; this.save(); }
	}
	setOrgStaff(id: string, staff_ids: string[]) {
		const o = this.d.orgUnits.find((x) => x.id === id);
		if (o) { o.staff_ids = staff_ids; this.save(); }
	}
	setOrgClergy(id: string, clergy_id: string | null) {
		const o = this.d.orgUnits.find((x) => x.id === id);
		if (o) { o.clergy_id = clergy_id || null; this.save(); }
	}
	moveOrgUnit(id: string, dir: -1 | 1) {
		const o = this.d.orgUnits.find((x) => x.id === id);
		if (!o) return;
		const sibs = this.d.orgUnits.filter((x) => x.parent_id === o.parent_id).sort((a, b) => a.sort_order - b.sort_order);
		const i = sibs.indexOf(o), j = i + dir;
		if (j < 0 || j >= sibs.length) return;
		[sibs[i].sort_order, sibs[j].sort_order] = [sibs[j].sort_order, sibs[i].sort_order];
		this.save();
	}
	setMeeting(meeting: string, field: 'chair' | 'secretary', value: string) {
		const m = this.d.meetings.find((x) => x.meeting === meeting);
		if (m) { m[field] = value.trim(); this.save(); }
	}
	deleteOrgUnit(id: string) {
		const ids = new Set([id, ...this.d.orgUnits.filter((o) => o.parent_id === id).map((o) => o.id)]);
		const names = this.d.orgUnits.filter((o) => ids.has(o.id)).map((o) => o.name);
		if (this.d.affiliations.some((a) => names.includes(a.org) && !a.end_date)) return false;
		this.d.orgUnits = this.d.orgUnits.filter((o) => !ids.has(o.id));
		this.save();
		return true;
	}

	// 공동체·소그룹 소속 (출석부 자료. 이동 이력은 따로 남기지 않음)
	setGroup(person_id: string, community: string, small_group: string) {
		const cur = this.groupOf(person_id);
		const label = (c?: { community: string; small_group: string }) => (c ? `${c.community} › ${c.small_group}` : null);
		const before = label(cur);
		if (!community || !small_group) {
			if (cur) this.d.personGroups = this.d.personGroups.filter((g) => g.person_id !== person_id);
		} else if (cur) { cur.community = community; cur.small_group = small_group; }
		else this.d.personGroups.push({ person_id, community, small_group });
		this.d.changeLog.unshift({ id: uid(), person_id, at: now(), by: this.who, field: '소그룹', before, after: community && small_group ? `${community} › ${small_group}` : null });
		this.save();
	}

	// 새가족 등록: 교적 카드 + 재적(등록) + 동의 기록
	createPerson(p: Omit<T.Person, 'id'>, regDate: string | null, consents: T.ConsentKind[], method: T.ConsentMethod) {
		const id = uid();
		this.d.people.push({ ...p, id });
		this.d.statusEvents.push({ id: uid(), person_id: id, kind: '등록', event_date: regDate, reason: '새가족', church: null });
		for (const kind of consents)
			this.d.consents.push({ id: uid(), person_id: id, kind, policy_version: POLICY_VERSION, consent_date: today(), method, guardian_name: null, revoked_on: null });
		this.change(id, '교적 카드', '교인 등록');
		this.assignNameNotes(p.name);
		this.log('수정', p.name);
		return id;
	}

	// 엑셀 일괄 등록: 미리 확인을 마친 줄들을 한꺼번에 등록 (교적 카드 + 재적 + 신급 + 직분 + 소그룹 + 세대).
	// 변경 이력은 사람마다 남기고, 접속 기록과 저장은 한 번만. 등록한 사람 수와 만든 세대 수를 돌려줌
	importPeople(rows: ImportRow[], opts: { consent: boolean; method: T.ConsentMethod; sameAddressHousehold: boolean }): { added: number; households: number } {
		if (!this.perms.edit || !rows.length) return { added: 0, households: 0 };
		const today = todayIso();
		const made: { id: string; r: ImportRow }[] = [];
		for (const r of rows) {
			const id = uid();
			made.push({ id, r });
			const same = r.guide_name ? this.d.people.filter((p) => p.name === r.guide_name) : [];
			this.d.people.push({
				id, name: r.name, name_note: r.name_note, phone: r.phone, gender: r.gender, birth_date: r.birth_date, email: r.email, has_account: false,
				birth_lunar: r.birth_lunar, reg_no: null, address_zip: r.address_zip, address1: r.address1, address2: r.address2, occupation: r.occupation,
				workplace: r.workplace, car_number: r.car_number, marital_status: r.marital_status, wedding_date: r.wedding_date, previous_church: r.previous_church,
				guide_person_id: same.length === 1 ? same[0].id : null, guide_name: same.length === 1 ? null : r.guide_name, sms_opt_out: false,
				faith_checked_on: !r.faith_kind && r.faith_checked ? r.reg_date ?? today : null, note: r.note, purged_on: null, photo: null,
				category_id: r.category_id, clergy_title: r.clergy, edu_dept: r.edu_dept, mission_society: r.mission_society, big_family_head_id: null, big_family_relation: null
			});
			// 재적: 등록(또는 전입·복적) 다음에, 재적이 아닌 상태면 그 상태를 이어서 남김 (등록일이 같은 날이면 입력 순서가 뒤인 것이 지금 상태)
			const kinds: T.StatusKind[] = r.status === '등록' ? ['등록'] : r.status === '전입' || r.status === '복적' ? [r.status] : ['등록', r.status];
			for (const kind of kinds) this.d.statusEvents.push({ id: uid(), person_id: id, kind, event_date: r.reg_date, reason: '엑셀 일괄 등록', church: null });
			if (r.faith_kind) this.d.faithEvents.push({ id: uid(), person_id: id, kind: r.faith_kind, event_date: r.faith_date, church: null, officiant: null, note: null });
			if (r.office) this.d.officeTerms.push({ id: uid(), person_id: id, office: r.office, rank_status: r.office_status, start_date: null, end_date: null, church: null, note: null });
			if (r.community && r.small_group && this.groupsIn(r.community).some((g) => g.name === r.small_group)) this.d.personGroups.push({ person_id: id, community: r.community, small_group: r.small_group });
			if (opts.consent) this.d.consents.push({ id: uid(), person_id: id, kind: '교적 등록', policy_version: POLICY_VERSION, consent_date: today, method: opts.method, guardian_name: null, revoked_on: null });
			this.change(id, '교적 카드', '엑셀 일괄 등록');
		}
		// 세대: 세대주가 적힌 사람은 그 세대주의 세대로, 나머지는 새 세대 (같은 주소끼리 묶기를 고른 경우 같은 주소는 한 세대)
		const headOf = (r: ImportRow): string | null => {
			if (!r.head_name || r.relation === '본인') return null;
			const inBatch = made.filter((m) => m.r.name === r.head_name && m.r !== r);
			if (inBatch.length === 1) return inBatch[0].id;
			const old = this.d.people.filter((p) => p.name === r.head_name && !made.some((m) => m.id === p.id));
			return !inBatch.length && old.length === 1 ? old[0].id : null;
		};
		const before = this.d.households.length;
		const byAddr = new Map<string, string>();
		const key = (a: string | null) => (a ?? '').replace(/\s+/g, '').toLowerCase();
		const link: { id: string; r: ImportRow; head: string | null }[] = made.map((m) => ({ ...m, head: headOf(m.r) }));
		const ensureHome = (pid: string) => {
			const h = this.householdOf(pid);
			if (h) return h;
			const p = this.person(pid);
			const nh = this.createHousehold(p?.address1 ?? null);
			this.assignToHousehold(pid, nh.id, '본인');
			return nh;
		};
		for (const m of link.filter((x) => !x.head)) {
			const k = key(m.r.address1);
			const home = opts.sameAddressHousehold && k ? byAddr.get(k) : undefined;
			if (home) { this.assignToHousehold(m.id, home, '기타'); continue; }
			const h = this.createHousehold(m.r.address1);
			this.assignToHousehold(m.id, h.id, '본인');
			if (k) byAddr.set(k, h.id);
		}
		for (const m of link.filter((x) => x.head)) this.assignToHousehold(m.id, ensureHome(m.head!).id, m.r.relation);
		for (const name of new Set(rows.map((r) => r.name))) this.assignNameNotes(name);
		this.log('수정', `엑셀 일괄 등록 ${made.length}명`);
		return { added: made.length, households: this.d.households.length - before };
	}

	// ---- 세대 ----
	createHousehold(address: string | null) {
		// 지금 있는 가장 큰 번호 다음 (중간 세대를 지워도 번호가 겹치지 않게)
		const max = this.d.households.reduce((m, h) => Math.max(m, +(h.no.match(/^H-(\d+)$/)?.[1] ?? 0)), 0);
		const nextNo = `H-${String(max + 1).padStart(3, '0')}`;
		const h: T.Household = { id: uid(), no: nextNo, zip: null, address, home_phone: null, note: null };
		this.d.households.push(h);
		this.save();
		return h;
	}
	// 세대원이 없는 세대만 지움
	deleteHousehold(id: string): boolean {
		const h = this.d.households.find((x) => x.id === id);
		if (!h || this.d.householdMembers.some((m) => m.household_id === id)) return false;
		this.d.households = this.d.households.filter((x) => x.id !== id);
		this.log('수정', `세대 ${h.no} 삭제`);
		return true;
	}
	private nextOrder(household_id: string) {
		return Math.max(0, ...this.membersOfHousehold(household_id).map((m) => m.sort_order)) + 1;
	}
	// 세대원이 보이는 순서를 한 칸 위(-1)·아래(1)로. 번호가 겹치거나 비어 있어도 1부터 다시 매김
	moveMember(member_id: string, dir: -1 | 1) {
		const m = this.d.householdMembers.find((x) => x.id === member_id);
		if (!m) return;
		const list = this.membersOfHousehold(m.household_id);
		const i = list.findIndex((x) => x.id === member_id);
		const j = i + dir;
		if (j < 0 || j >= list.length) return;
		[list[i], list[j]] = [list[j], list[i]];
		list.forEach((x, k) => (x.sort_order = k + 1));
		this.save();
	}
	// 한 사람은 한 세대에만 속함: 이미 있으면 옮김
	assignToHousehold(person_id: string, household_id: string, relation: string) {
		this.d.householdMembers = this.d.householdMembers.filter((m) => m.person_id !== person_id);
		const order = this.nextOrder(household_id);
		this.d.householdMembers.push({ id: uid(), household_id, person_id, name: '', birth_year: null, relation, sort_order: order, note: null });
		this.change(person_id, '세대', `${this.d.households.find((h) => h.id === household_id)?.no} (${relation})`);
		this.save();
	}
	addNonMember(household_id: string, name: string, birth_year: number | null, relation: string) {
		const order = this.nextOrder(household_id);
		this.d.householdMembers.push({ id: uid(), household_id, person_id: null, name, birth_year, relation, sort_order: order, note: '교인 아님' });
		this.save();
	}
	setRelation(member_id: string, relation: string) {
		const m = this.d.householdMembers.find((x) => x.id === member_id);
		if (m) { m.relation = relation; this.save(); }
	}
	removeFromHousehold(member_id: string) {
		this.d.householdMembers = this.d.householdMembers.filter((x) => x.id !== member_id);
		this.save();
	}
	// 분가: 새 세대를 만들고 세대원을 옮김
	split(member_ids: string[]) {
		const first = this.d.householdMembers.find((m) => m.id === member_ids[0]);
		const src = this.d.households.find((h) => h.id === first?.household_id);
		const h = this.createHousehold(src?.address ?? null);
		member_ids.forEach((mid, i) => {
			const m = this.d.householdMembers.find((x) => x.id === mid);
			if (m) { m.household_id = h.id; m.sort_order = i + 1; m.relation = i === 0 ? '본인' : m.relation; }
		});
		this.save();
		return h;
	}

	// 중복 확인: 이름 또는 전화가 같은 사람
	findDuplicates(name: string, phone: string) {
		const digits = phone.replace(/\D/g, '');
		return this.d.people.filter((p) => (name && p.name === name) || (digits.length >= 7 && (p.phone ?? '').replace(/\D/g, '') === digits));
	}
}

export const registry = new Registry();
