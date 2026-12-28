// 로그인 상태·등급 관리: 서버(PHP, /api/v1)와 이야기하는 부분. (ch-manage 전용 파일)
// 로그인·가입·비밀번호는 raju-auth(통합 로그인)가 맡는다. 로그인이 필요하면 서버가 알려 준 raju-auth 주소로 보낸다.
// 권한은 서버가 계산해서 내려 주고, 화면은 그 값을 보여 주기만 합니다. 화면의 확인은 편의일 뿐이고,
// 서버는 모든 요청에서 로그인·등급·CSRF 를 다시 확인합니다.
import { hrefTo } from './paths.ts';
import type { AppUser, Grade, GradeDef, Perms } from './types.ts';

export class ApiError extends Error {
	constructor(public code: string, message: string, public status: number, public url = '') {
		super(message);
	}
}

const NO_PERMS: Perms = { edit: false, export: false, visit: false, admin: false };
const apiBase = () => hrefTo('/api/v1'); // 서브폴더 설치도 맞도록 호출할 때 계산

interface MePayload {
	church?: string; // 교회 이름 (로그인 전 화면에 보임)
	privacy?: { officer: string; phone: string; email: string }; // 개인정보 처리방침에 보일 책임자·문의처
	leaderTitle?: string; // 모임 이름 + 담당 호칭 (예: 구역 구역장)
	loginUrl?: string; // 로그인이 필요할 때 보낼 raju-auth 주소
	authHome?: string; // raju-auth 첫 화면 (내 정보·다른 프로그램)
	passwordUrl?: string; // raju-auth 비밀번호 변경
	user: AppUser | null;
	perms?: Perms;
	grades?: GradeDef[];
	csrf?: string;
}

class Auth {
	ready = $state(false); // 처음 로그인 상태를 서버에 물어본 뒤 true
	notInstalled = $state(false);
	churchName = $state(''); // 교회 이름: 로그인하기 전에도 서버가 알려 줌
	privacy = $state({ officer: '', phone: '', email: '' }); // 개인정보 책임자·문의처: 이것도 로그인 전에 보임
	leaderTitle = $state('소그룹 인도자'); // 처리방침 화면에 쓰는 담당 호칭
	netError = $state('');
	loginUrl = '';
	authHome = $state('');
	passwordUrl = $state('');
	user = $state<AppUser | null>(null);
	perms = $state<Perms>(NO_PERMS);
	grades = $state<GradeDef[]>([]);
	users = $state<AppUser[]>([]); // 최고관리자만 받아 옴
	opError = $state(''); // 회원 관리 중 생긴 오류 (관리자 화면에 보임)
	private csrf = '';
	/** 마지막으로 화면을 쓴 때. 저절로 보내는 확인이 '쓰는 중'으로 세어지지 않게 하려고 적어 둔다 */
	lastInput = Date.now();
	/** 로그인 화면으로 떠나기 직전에 할 일 (sync 가 저장하지 못한 내용을 이 탭에 맡겨 둔다) */
	beforeLogin: (() => void) | null = null;

	/** 서버 호출. 실패하면 ApiError. 로그인이 풀렸으면(401) 화면도 로그아웃 상태로 */
	// opts.keep: 로그인이 풀려(401) 있어도 화면을 로그인 화면으로 바꾸지 않는다. (입력하던 내용을 지키려고, 호출한 쪽이 다시 로그인을 받는다)
	async api<T = unknown>(method: string, path: string, body?: unknown, opts?: { keep?: boolean; idle?: boolean }): Promise<T> {
		// idle: 사용자가 아니라 화면이 저절로 보내는 요청. 서버가 30분 잠금 시간을 새로 세지 않는다.
		if (opts?.idle) path += (path.includes('?') ? '&' : '?') + 'idle=1';
		let res: Response;
		try {
			res = await fetch(apiBase() + path, {
				method,
				credentials: 'same-origin',
				headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(this.csrf ? { 'x-csrf-token': this.csrf } : {}) },
				body: body === undefined ? undefined : JSON.stringify(body)
			});
		} catch {
			throw new ApiError('network', '서버에 연결하지 못했습니다. 인터넷 연결을 확인해 주세요.', 0);
		}
		let j: { ok?: boolean; data?: T; error?: { code: string; message: string; url?: string } } | null = null;
		let raw = '';
		try { raw = await res.text(); j = JSON.parse(raw); } catch { /* JSON 이 아닌 응답: 호스팅의 보안 장치나 서버 오류 */ }
		if (!j || !j.ok) {
			const code = j?.error?.code ?? 'server_error';
			// 로그인이 끝났거나 비밀번호를 다시 확인해야 하면(401) raju-auth 로 보낸다. keep 이면 호출한 쪽이 먼저 할 일을 한 뒤 보낸다.
			if (res.status === 401 && j?.error?.url) {
				this.loginUrl = j.error.url;
				if (!opts?.keep) this.goLogin();
			}
			// 서버가 보낸 문장이 없으면(호스팅이 먼저 막은 경우 등) 번호를 보여 줘서 원인을 찾기 쉽게 한다
			const why = res.status === 413 || res.status === 404 && path === '/sync' ? ' (한 번에 보내는 양이 호스팅 한도를 넘었을 수 있습니다)' : '';
			throw new ApiError(code, j?.error?.message ?? `서버 응답을 읽지 못했습니다. (HTTP ${res.status})${why}`, res.status, j?.error?.url ?? '');
		}
		return j.data as T;
	}

	private clear() {
		this.user = null;
		this.perms = NO_PERMS;
		this.users = [];
	}
	private apply(d: MePayload) {
		this.user = d.user;
		if (d.church !== undefined) this.churchName = d.church;
		if (d.privacy) this.privacy = d.privacy;
		if (d.leaderTitle) this.leaderTitle = d.leaderTitle;
		if (d.loginUrl) this.loginUrl = d.loginUrl;
		if (d.authHome) this.authHome = d.authHome;
		if (d.passwordUrl) this.passwordUrl = d.passwordUrl;
		this.perms = d.perms ?? NO_PERMS;
		if (d.grades) this.grades = d.grades;
		if (d.csrf) this.csrf = d.csrf;
		if (!d.user) this.users = [];
	}

	/** raju-auth 로그인으로 보낸다. 로그인을 마치면 지금 보던 화면으로 돌아온다. */
	goLogin(url = this.loginUrl) {
		if (!url) return;
		this.beforeLogin?.();
		this.clear();
		const u = new URL(url, location.href);
		if (u.searchParams.has('return')) u.searchParams.set('return', location.pathname + location.search);
		// 소개 페이지의 '데모 사이트 구경하기'(?demo=1)로 들어오면 통합 로그인에 체험 계정 안내를 보여 준다.
		if (new URLSearchParams(location.search).get('demo') === '1') u.searchParams.set('demo', '1');
		location.assign(u.toString());
	}

	async init() {
		const touch = () => { this.lastInput = Date.now(); };
		for (const ev of ['pointerdown', 'keydown', 'wheel', 'touchmove']) window.addEventListener(ev, touch, { passive: true, capture: true });
		try {
			const d = await this.api<MePayload>('GET', '/auth/me');
			this.apply(d);
			if (!this.user) { this.goLogin(); return; } // 화면은 '불러오는 중'인 채로 raju-auth 로 넘어간다
			if (this.user.is_super && !this.user.is_demo) await this.loadUsers();
		} catch (e) {
			if (e instanceof ApiError && e.code === 'not_installed') this.notInstalled = true;
			else this.netError = e instanceof Error ? e.message : '서버에 연결하지 못했습니다.';
		}
		this.ready = true;
	}

	/** 교적에서 로그아웃하고, raju-auth 에서도 로그아웃한다(모든 프로그램). */
	async logout() {
		let url = '';
		try { url = (await this.api<{ csrf: string; url: string }>('POST', '/auth/logout')).url; } catch { /* 이미 끝났으면 그대로 */ }
		this.clear();
		if (url) location.assign(url);
	}

	/** 내 정보·비밀번호는 raju-auth 화면에서 */
	openAccount(kind: 'home' | 'password') {
		const url = kind === 'password' ? this.passwordUrl : this.authHome;
		if (url) location.assign(kind === 'password' ? url : url + 'me');
	}

	// ---- 회원 관리 (최고관리자) ----
	async loadUsers() {
		const d = await this.api<{ users: AppUser[]; grades: GradeDef[] }>('GET', '/users');
		this.users = d.users;
		this.grades = d.grades;
	}

	/** 등급 지정 (승인 대기인 사람은 approve). 오류는 opError 에 담아 관리자 화면에 보여 줌 */
	async userAction(id: string, action: 'approve' | 'grade', body: Record<string, unknown>) {
		this.opError = '';
		try {
			const d = await this.api<{ users: AppUser[] }>('POST', `/users/${id}/${action}`, body);
			this.users = d.users;
		} catch (e) {
			this.opError = e instanceof Error ? e.message : '처리하지 못했습니다.';
			await this.loadUsers().catch(() => {}); // 화면을 서버 상태에 다시 맞춤 (체크박스 등)
		}
	}
	async gradeAction(grade: Grade, body: { name: string } | { perm: 'edit' | 'export' | 'admin'; value: boolean }) {
		this.opError = '';
		try {
			this.grades = (await this.api<{ grades: GradeDef[] }>('POST', `/grades/${grade}`, body)).grades;
		} catch (e) {
			this.opError = e instanceof Error ? e.message : '처리하지 못했습니다.';
			await this.loadUsers().catch(() => {});
		}
	}
}

export const auth = new Auth();
