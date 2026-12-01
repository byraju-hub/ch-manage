<?php
declare(strict_types=1);

// 로그인 상태, raju-auth 입장권 받기, 로그아웃.
// 로그인·가입·비밀번호 변경·임시 비밀번호는 raju-auth(통합 로그인)가 맡는다. 교적은 등급만 정한다.

/** 화면이 로그인 상태를 알기 위한 묶음. 로그인하지 않았으면 user 가 null 이고 loginUrl 로 보낸다. */
function me_payload(?array $u): array
{
    $ci = json_decode((string)val('SELECT church_info FROM ' . t('site_settings') . ' WHERE id = 1'), true) ?: [];
    $church = (string)($ci['name'] ?? '');
    // 개인정보 처리방침 화면(로그인 전에도 열림)에 보일 책임자·문의처. 비워 두면 교회 대표 전화·이메일을 쓴다.
    $s = fn(string $k): string => mb_substr(trim((string)($ci[$k] ?? '')), 0, 100);
    $privacy = ['officer' => $s('privacyOfficer'), 'phone' => $s('privacyPhone') ?: $s('phone'), 'email' => $s('privacyEmail') ?: $s('email')];
    $home = cm_app_home();
    $f = auth_failure();
    $links = [
        'loginUrl' => $f['url'] ?? ra()->loginUrl($home),
        'loginReason' => $f['reason'] ?? 'login',
        'loginMessage' => $f['message'] ?? '',
        'authHome' => ra()->homeUrl(),
        'passwordUrl' => ra()->passwordUrl($home),
    ];
    $base = ['church' => $church, 'privacy' => $privacy, 'leaderTitle' => leader_title(), 'csrf' => csrf_token()] + $links;
    if (!$u) return $base + ['user' => null];
    $dec = row('SELECT name FROM ' . t('users') . ' WHERE id = ?', [$u['decided_by'] ?? 0]);
    $u['decided_by_name'] = $dec['name'] ?? null;
    return $base + ['user' => user_payload($u), 'perms' => perms_of($u), 'grades' => grade_defs()];
}

route('GET', '/auth/me', function () {
    check_origin();
    json_out(me_payload(current_user()));
});

// raju-auth 가 보낸 1회용 입장권을 받는 주소 (raju-auth 에 callback_path 로 등록되어 있다).
// 확인되면 교적 세션을 새로 만들고 원래 보던 화면으로 돌아간다.
route('GET', '/auth/callback', function () {
    session_boot();
    $r = ra()->redeem((string)($_GET['t'] ?? ''));
    if (!$r['ok']) {
        header('Location: ' . $r['url'], true, 303);
        exit;
    }
    session_regenerate_id(true); // 세션 고정 공격 방지
    $_SESSION = ['raju_auth' => $r['state']];
    $u = cm_user_for($r['account']);
    q('UPDATE ' . t('users') . ' SET last_login_at = NOW() WHERE id = ?', [$u['id']]);
    audit('로그인', $u['name']);
    header('Cache-Control: no-store');
    header('Location: ' . ra()->safeReturn((string)($_GET['r'] ?? '')), true, 303);
    exit;
});

// 교적 세션을 지우고, 모든 프로그램에서 로그아웃하도록 raju-auth 로그아웃 주소를 돌려준다.
route('POST', '/auth/logout', function () {
    check_origin();
    $u = current_user();
    if ($u) audit('로그아웃', $u['name']);
    session_boot();
    $_SESSION = [];
    session_regenerate_id(true);
    json_out(['csrf' => csrf_token(), 'url' => ra()->logoutUrl()]);
});
