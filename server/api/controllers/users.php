<?php
declare(strict_types=1);

// 사용자 설정(최고관리자): 교적 등급 지정과 등급별 할 수 있는 일.
// 가입·교인 확인·교적 사용 허가·정지·임시 비밀번호·최고관리자 지정은 raju-auth(통합 로그인) 관리 화면에서 한다.
// 교적 사용 허가를 받은 사람은 한 번도 들어오지 않았어도 이 목록에 등급 없는 줄('승인 대기')로 올라오고, 여기서 등급을 정하면 쓸 수 있다.

/** raju-auth 에서 온 사람만 (연결 전의 옛 줄·체험 계정 줄은 빼고) */
function users_list(): array
{
    $sql = 'SELECT u.*, d.name AS decided_by_name FROM ' . t('users') . ' u LEFT JOIN ' . t('users') . ' d ON d.id = u.decided_by'
        . ' WHERE u.account_id IS NOT NULL AND COALESCE(u.is_demo, 0) = 0'
        . ' ORDER BY (u.grade IS NULL) DESC, u.requested_at DESC, u.id DESC';
    // raju-auth 에서 교적 사용 허가를 받았지만 아직 한 번도 들어오지 않은 사람도 줄을 만들어 목록에 올린다.
    foreach (cm_ra_unlisted() as $a) cm_user_row($a);
    // 화면이 보는 상태·최고관리자 표시는 raju-auth 의 값으로 다시 계산한다.
    $rows = rows($sql);
    $out = [];
    foreach ($rows as $r) {
        $a = ra()->account((int)$r['account_id']);
        if (!$a || !$a['can_use']) continue; // 교적 사용 허가가 없어진 사람은 목록에서 뺀다
        $r['is_super'] = $a['is_manager'] ? 1 : 0;
        $r['login_id'] = $a['login_id'];
        $r['status'] = ($a['is_manager'] || $r['grade'] !== null) ? '사용' : '승인 대기';
        $out[] = user_payload($r);
    }
    return $out;
}

function find_user(int $id): array
{
    $u = row('SELECT * FROM ' . t('users') . ' WHERE id = ? AND account_id IS NOT NULL', [$id]);
    if (!$u) json_fail('not_found', '사용자를 찾을 수 없습니다.', 404);
    return $u;
}

route('GET', '/users', function () {
    require_super();
    json_out(['users' => users_list(), 'grades' => grade_defs()]);
});

// 처음 들어온 사람(등급 없음)에게 등급을 정해 쓸 수 있게 한다.
route('POST', '/users/{id}/approve', function (int $id) {
    $me = require_super();
    $u = find_user($id);
    $grade = in_enum(body(), 'grade', ['A', 'B', 'C', 'D'], '등급');
    q('UPDATE ' . t('users') . " SET status = '사용', grade = ?, decided_at = NOW(), decided_by = ? WHERE id = ?", [$grade, $me['id'], $id]);
    audit('회원 승인', $u['name'], ['grade' => $grade]);
    json_out(['users' => users_list()]);
});

route('POST', '/users/{id}/grade', function (int $id) {
    $me = require_super();
    $u = find_user($id);
    $grade = in_enum(body(), 'grade', ['A', 'B', 'C', 'D'], '등급');
    q('UPDATE ' . t('users') . " SET grade = ?, status = '사용', decided_at = COALESCE(decided_at, NOW()), decided_by = COALESCE(decided_by, ?) WHERE id = ?", [$grade, $me['id'], $id]);
    audit('등급 변경', $u['name'], ['grade' => $grade]);
    json_out(['users' => users_list()]);
});

// 등급 이름 또는 등급별 권한 바꾸기. 심방은 A 등급 고정이라 바꿀 수 없다.
route('POST', '/grades/{grade}', function (string $grade) {
    require_super();
    $b = body();
    if (array_key_exists('name', $b)) {
        $name = in_str($b, 'name', 40, true, '등급 이름');
        q('UPDATE ' . t('grades') . ' SET name = ? WHERE grade = ?', [$name, $grade]);
        audit('등급 이름 변경', $grade, ['name' => $name]);
    } else {
        if ($grade === 'D') json_fail('forbidden', 'D 등급(' . leader_title() . ')의 권한은 바꿀 수 없습니다.', 403);
        $perm = in_enum($b, 'perm', ['edit', 'export', 'admin'], '권한');
        $col = ['edit' => 'can_edit', 'export' => 'can_export', 'admin' => 'is_site_admin'][$perm];
        $value = !empty($b['value']) ? 1 : 0;
        q('UPDATE ' . t('grades') . " SET $col = ? WHERE grade = ?", [$value, $grade]);
        audit('등급 권한 ' . ($value ? '부여' : '해제'), $grade, ['perm' => $perm]);
    }
    json_out(['grades' => grade_defs()]);
});
