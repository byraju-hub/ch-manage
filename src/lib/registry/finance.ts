// 재정 관리(fin-manage)로 넘어가기. 같은 도메인의 형제 폴더(기본 /fm)로 이동하면, 재정이 raju-auth(통합 로그인)로
// 로그인을 확인한다. 이미 raju-auth 에 로그인되어 있으므로 비밀번호를 다시 묻지 않는다(재정의 보안 수준이 더 높으면 묻는다).
import { registry } from './store.svelte.ts';
import { hrefTo } from './paths.ts';

/** 이 사이트 폴더의 부모 주소. 사이트가 /cm 이면 '' (맨 위), /church/cm 이면 '/church' */
function parentBase(): string {
	const root = hrefTo('/').replace(/\/$/, '');
	return root.slice(0, root.lastIndexOf('/'));
}

/** 재정 관리를 연다. 이 창이 재정으로 넘어간다. (예전과 같은 모양을 지키려고 오류 문장 자리를 남겨 둠) */
export async function openFinance(): Promise<string | null> {
	window.location.assign(`${parentBase()}/${registry.features.finance.path || 'fm'}/`);
	return null;
}
