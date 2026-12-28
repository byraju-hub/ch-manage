<?php
declare(strict_types=1);

// 세션, CSRF 방어, 등급(권한) 계산.
//
// 로그인은 raju-auth(통합 로그인)가 맡는다. 교적 세션에는 raju-auth 가 준 상태(raju_auth)만 두고, 요청마다 연결 파일로
// "지금도 로그인되어 있고 교적을 써도 되는가"를 확인한다. 그래서 raju-auth 에서 로그아웃·정지·비밀번호 변경을 하면 바로 끝난다.
// 30분 동안 쓰지 않으면 비밀번호를 다시 묻는 것도 raju-auth 의 보안 수준 2가 맡는다.
//
// 등급: A 전임 교역자 > B 교적 관리 > C 열람 > D 소그룹 인도자. 교적에서는 등급만 정한다.
// 교적의 '최고관리자'(is_super)는 raju-auth 의 최고관리자와 교적 책임자다. 모든 교적 권한을 갖는다.
// 심방(심방 기록·소그룹 특이사항·이전 프로그램 메모)은 A 등급만이다. 등급 설정이나 최고관리자 여부와 관계없이 고정.

const SESSION_LIFETIME_SECONDS = 12 * 3600; // 교적 세션 파일 보관 시간. 실제 로그인 유지는 raju-auth 가 정한다.

function session_boot(): void
{
    if (session_status() === PHP_SESSION_ACTIVE) return;
    // 같은 도메인의 다른 프로그램과 쿠키가 섞이지 않도록 이 사이트 폴더(예: /cm)에만 쿠키를 보낸다.
    $base = cm_script_base(2);
    $https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') || (($_SERVER['HTTP_X_FORWARDED_PROTO'] ?? '') === 'https');
    // 세션 파일은 이 프로그램 전용 폴더에 둔다. (공용 폴더는 다른 프로그램이 정한 짧은 만료 시간에 지워질 수 있다.)
    $dir = CM_DATA . '/sessions';
    if (!is_dir($dir)) @mkdir($dir, 0700, true);
    if (is_dir($dir) && is_writable($dir)) session_save_path($dir);
    ini_set('session.gc_maxlifetime', (string)SESSION_LIFETIME_SECONDS);
    session_name('cm_sid');
    session_set_cookie_params([
        'lifetime' => 0,
        'path' => $base === '' ? '/' : $base,
        'secure' => $https,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
    session_start();
}

function csrf_token(): string
{
    session_boot();
    if (empty($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(32));
    return $_SESSION['csrf'];
}

function is_unsafe_method(): bool
{
    return !in_array(req_method(), ['GET', 'HEAD', 'OPTIONS'], true);
}

/** 다른 사이트에서 보낸 요청이면 막는다 (Origin 의 주소가 이 사이트와 다를 때). */
function check_origin(): void
{
    $origin = $_SERVER['HTTP_ORIGIN'] ?? '';
    if ($origin === '') return;
    $oh = strtolower((string)parse_url($origin, PHP_URL_HOST));
    $hh = strtolower(preg_replace('/:\d+$/', '', (string)($_SERVER['HTTP_HOST'] ?? '')));
    if ($oh !== $hh) json_fail('forbidden_origin', '허용되지 않는 요청입니다.', 403);
}

function verify_csrf(): void
{
    $sent = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    $have = $_SESSION['csrf'] ?? '';
    if ($have === '' || !is_string($sent) || !hash_equals($have, $sent)) {
        json_fail('csrf', '페이지가 오래되었습니다. 새로고침한 뒤 다시 시도해 주세요.', 403);
    }
}

/** 로그인이 안 되었을 때 raju-auth 가 알려 준 이유와 보낼 주소 (require_user 가 401/403 응답에 담는다) */
function auth_failure(?array $set = null): ?array
{
    static $f = null;
    if ($set !== null) $f = $set;
    return $f;
}

/**
 * 로그인한 사용자. raju-auth 계정과 교적 사용자 줄(cm_users)을 합친 모양이다. 없으면 null.
 * status: '사용'(등급이 있거나 최고관리자) · '승인 대기'(교적 사용 허가는 받았지만 아직 등급이 없음)
 * @return array<string, mixed>|null
 */
function current_user(): ?array
{
    static $u = false;
    if ($u !== false) return $u;
    session_boot();
    $state = $_SESSION['raju_auth'] ?? null;
    if (!is_array($state)) return $u = null;
    // 화면이 저절로 보내는 확인(1분마다 버전 확인 등)은 ?idle=1 을 붙인다. 이것까지 '쓰는 중'으로 세면 자리를 비워도
    // 30분 잠금이 걸리지 않으므로, raju-auth 가 적는 마지막 사용 시각을 되돌린다.
    $idle = req_method() === 'GET' && ($_GET['idle'] ?? '') === '1';
    if ($idle) db()->beginTransaction();
    try {
        $r = ra()->check($state, 0, cm_app_home());
    } finally {
        if ($idle && db()->inTransaction()) db()->rollBack();
    }
    if (!$r['ok']) {
        auth_failure($r);
        if ($r['reason'] === 'login' || $r['reason'] === 'forbidden') unset($_SESSION['raju_auth'], $_SESSION['uid']);
        return $u = null;
    }
    return $u = cm_user_for($r['account']);
}

/**
 * raju-auth 계정의 교적 사용자 줄(cm_users)을 찾고, 없으면 만든다. 로그인할 때와
 * 사용자 목록이 아직 들어온 적 없는 사람을 미리 올릴 때 같이 쓴다. 세션은 건드리지 않는다.
 */
function cm_user_row(array $a): array
{
    $row = row('SELECT * FROM ' . t('users') . ' WHERE account_id = ?', [$a['id']]);
    if (!$row) {
        // 같은 아이디의 옛 줄(연결 전)이 있으면 그 줄을 잇고, 아니면 새로 만든다.
        $old = row('SELECT * FROM ' . t('users') . ' WHERE login_id = ? AND account_id IS NULL', [$a['login_id']]);
        if ($old && (int)($old['is_demo'] ?? 0) === 0) {
            q('UPDATE ' . t('users') . ' SET account_id = ? WHERE id = ?', [$a['id'], $old['id']]);
        } else {
            $login = val('SELECT 1 FROM ' . t('users') . ' WHERE login_id = ?', [$a['login_id']]) ? 'au' . $a['id'] : $a['login_id'];
            q('INSERT INTO ' . t('users') . " (account_id, login_id, password_hash, name, status, grade) VALUES (?, ?, '', ?, ?, ?)",
                [$a['id'], $login, $a['name'], $a['is_demo'] ? '사용' : '승인 대기', $a['is_demo'] ? 'A' : null]);
        }
        $row = row('SELECT * FROM ' . t('users') . ' WHERE account_id = ?', [$a['id']]);
    }
    return $row;
}

/**
 * raju-auth 계정에 맞는 교적 사용자 줄을 찾거나 만들고, 이름·아이디·연결된 교인을 raju-auth 에 맞춘다.
 * 처음 들어온 사람은 등급 없이 '승인 대기'로 만든다. 최고관리자·책임자가 '관리자 › 사용자 설정'에서 등급을 정한다.
 */
function cm_user_for(array $a): array
{
    $row = cm_user_row($a);
    // 연결된 교인은 raju-auth 가 주인이다. 교적에 없는 교인 번호면 비워 둔다.
    $pid = $a['person_id'] !== null && val('SELECT 1 FROM ' . t('people') . ' WHERE id = ?', [$a['person_id']]) ? $a['person_id'] : null;
    $phone = mb_substr($a['phone'], 0, 20);
    $email = mb_substr((string)$a['email'], 0, 100);
    if ($row['name'] !== $a['name'] || $row['person_id'] !== $pid || $row['phone'] !== $phone || $row['email'] !== $email) {
        q('UPDATE ' . t('users') . ' SET name = ?, person_id = ?, phone = ?, email = ? WHERE id = ?', [$a['name'], $pid, $phone, $email, $row['id']]);
        $row = array_merge($row, ['name' => $a['name'], 'person_id' => $pid, 'phone' => $phone, 'email' => $email]);
    }
    $_SESSION['uid'] = (int)$row['id']; // 접속 기록이 쓰는 교적 사용자 번호
    $super = $a['is_manager'] || $a['is_demo']; // 체험 계정은 모든 화면을 보되, guard_demo 가 쓰기를 막는다
    // 심방은 A 등급만 본다(최고관리자 여부와 관계없이). A 등급이 아직 아무도 없으면 처음 들어온 최고관리자에게 A 를 준다.
    // (예전에 설치할 때 첫 관리자를 A 등급으로 만든 것과 같다. 그 뒤의 최고관리자는 '관리자 › 사용자 설정'에서 정한다.)
    if ($a['is_manager'] && !$a['is_demo'] && $row['grade'] === null
        && !val('SELECT 1 FROM ' . t('users') . " WHERE grade = 'A' AND account_id IS NOT NULL AND COALESCE(is_demo, 0) = 0 LIMIT 1")) {
        q('UPDATE ' . t('users') . " SET grade = 'A', status = '사용', decided_at = NOW() WHERE id = ?", [$row['id']]);
        $row['grade'] = 'A';
        audit('등급 지정', $row['name'], ['grade' => 'A', 'why' => '첫 최고관리자']);
    }
    return array_merge($row, [
        'account_id' => $a['id'],
        'login_id' => $a['login_id'],
        'is_super' => $super ? 1 : 0,
        'is_demo' => $a['is_demo'] ? 1 : 0,
        'must_change_password' => 0,
        'status' => ($super || $row['grade'] !== null) ? '사용' : '승인 대기',
        'grade' => $a['is_demo'] ? 'A' : $row['grade'],
    ]);
}

/** 로그인을 요구한다. 변경 요청이면 CSRF 토큰도 확인한다. 등급이 아직 없으면 막는다. */
function require_user(bool $allowPending = false): array
{
    check_origin();
    $u = current_user();
    if (!$u) {
        $f = auth_failure();
        $reauth = ($f['reason'] ?? '') === 'reauth';
        json_fail($reauth ? 'reauth' : 'unauthorized', $f['message'] ?? '로그인이 필요합니다.', 401,
            ['url' => $f['url'] ?? ra()->loginUrl(cm_app_home()), 'reason' => $f['reason'] ?? 'login']);
    }
    if (is_unsafe_method()) verify_csrf();
    if ($u['status'] !== '사용' && !$allowPending) json_fail('pending', '교적 등급이 아직 정해지지 않았습니다. 최고관리자가 정하면 쓸 수 있어요.', 403);
    return $u;
}

/** 이 작업에 더 높은 보안 수준(3: 인증 앱, 지금은 최근 비밀번호 확인)이 필요할 때. 모자라면 401 과 다시 확인할 주소. */
function require_level(int $level): void
{
    $r = ra()->check($_SESSION['raju_auth'] ?? null, $level, cm_app_home());
    if (!$r['ok']) json_fail($r['reason'] === 'reauth' ? 'reauth' : 'unauthorized', $r['message'], 401, ['url' => $r['url'], 'reason' => $r['reason']]);
}

/** 최고관리자만 (등급 지정·등급 설정·백업). raju-auth 최고관리자와 교적 책임자. */
function require_super(): array
{
    $u = require_user();
    if ((int)$u['is_super'] !== 1) json_fail('forbidden', '최고관리자만 할 수 있습니다.', 403);
    return $u;
}

/** 교회 설정의 작은 모임 이름과 담당 호칭 (예: 구역 · 구역장). 정하지 않았으면 소그룹 · 인도자. */
function leader_terms(): array
{
    $ci = json_decode((string)val('SELECT church_info FROM ' . t('site_settings') . ' WHERE id = 1'), true) ?: [];
    return ['unit' => ($ci['unit2'] ?? '') ?: '소그룹', 'leader' => ($ci['leader'] ?? '') ?: '인도자'];
}

function leader_title(): string
{
    return implode(' ', leader_terms());
}

/** 등급별 권한 목록(grades 표)을 화면이 쓰는 모양으로. */
function grade_defs(): array
{
    $out = [];
    foreach (rows('SELECT * FROM ' . t('grades') . ' ORDER BY grade') as $g) {
        $out[] = [
            'grade' => $g['grade'],
            // D 등급 이름을 바꾼 적이 없으면 교회 설정의 호칭으로 보여 준다.
            'name' => $g['name'] === 'D · 소그룹 인도자' ? 'D · ' . leader_title() : $g['name'],
            'perms' => [
                'edit' => (int)$g['can_edit'] === 1, 'export' => (int)$g['can_export'] === 1,
                'visit' => $g['grade'] === 'A', // 심방은 A 등급 고정
                'admin' => (int)$g['is_site_admin'] === 1,
            ],
        ];
    }
    return $out;
}

/** 이 사용자가 할 수 있는 일. 서버는 모든 요청에서 이 값으로 다시 확인한다. */
function perms_of(array $u): array
{
    $none = ['edit' => false, 'export' => false, 'visit' => false, 'admin' => false];
    if ($u['status'] !== '사용') return $none;
    $visit = $u['grade'] === 'A';
    if ((int)$u['is_super'] === 1) return ['edit' => true, 'export' => true, 'visit' => $visit, 'admin' => true];
    foreach (grade_defs() as $g) {
        if ($g['grade'] === $u['grade']) return array_merge($g['perms'], ['visit' => $visit]);
    }
    return $none;
}

function require_perm(string $perm): array
{
    $u = require_user();
    if (!(perms_of($u)[$perm] ?? false)) json_fail('forbidden', '이 작업을 할 권한이 없습니다.', 403);
    return $u;
}

/** 화면이 쓰는 회원 모양. 비밀번호 관련 값은 절대 넣지 않는다. */
function user_payload(array $u): array
{
    return [
        'id' => (string)$u['id'],
        'account_id' => isset($u['account_id']) ? (string)$u['account_id'] : null,
        'login_id' => $u['login_id'],
        'name' => $u['name'],
        'email' => $u['email'] === '' ? null : $u['email'],
        'phone' => $u['phone'] === '' ? null : $u['phone'],
        'person_id' => $u['person_id'] === null ? null : (string)$u['person_id'],
        'status' => $u['status'],
        'grade' => $u['grade'],
        'is_super' => (int)$u['is_super'] === 1,
        'is_demo' => (int)($u['is_demo'] ?? 0) === 1,
        'requested_at' => substr((string)$u['requested_at'], 0, 10),
        'decided_at' => $u['decided_at'] === null ? null : substr((string)$u['decided_at'], 0, 10),
        'decided_by' => $u['decided_by_name'] ?? null,
        'note' => $u['note'] === '' ? null : $u['note'],
        'must_change_password' => (int)$u['must_change_password'] === 1,
    ];
}

/** 접속 기록. 쓴 사람 이름은 로그인한 사용자에서 가져온다. 기록이 실패해도 본 작업은 막지 않되, 실패는 app.log 에 남긴다. */
function audit(string $action, string $target = '', ?array $detail = null): void
{
    try {
        if (!isset($_SESSION)) session_boot(); // 이미 닫은 세션(오래 걸리는 작업)은 다시 열지 않고 값만 읽는다
        $uid = $_SESSION['uid'] ?? null;
        $who = $uid ? (string)val('SELECT name FROM ' . t('users') . ' WHERE id = ?', [$uid]) : '';
        // 자세한 내용(detail)은 한 줄로 줄여 대상 칸에 붙인다 (접속 기록 표에는 대상 칸 하나뿐)
        if ($detail) $target = trim($target . ' ' . json_encode($detail, JSON_UNESCAPED_UNICODE));
        q(
            'INSERT INTO ' . t('access_log') . ' (id, user_id, who, ip, action, target) VALUES (?,?,?,?,?,?)',
            [new_uuid(), $uid, mb_substr($who, 0, 50), client_ip() ?: null, mb_substr($action, 0, 40), mb_substr($target, 0, 100)]
        );
    } catch (Throwable $e) {
        cm_log('error', 'audit: ' . $e->getMessage());
    }
}

/** 소그룹 인도자(D 등급)인가. 최고관리자로 지정되면 인도자 전용 제한을 받지 않는다. */
function is_leader_user(array $u): bool
{
    return $u['status'] === '사용' && ($u['grade'] ?? null) === 'D' && (int)$u['is_super'] !== 1;
}
