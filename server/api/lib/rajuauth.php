<?php
declare(strict_types=1);

// raju-auth(통합 로그인) 연결. 계정·비밀번호·사용 허가는 raju-auth 가 맡고, 교적은 등급(A·B·C·D)만 정한다.
// 이 파일의 cm_ra_* 함수는 PDO 와 앞글자만 받는다. 설치 화면과 마이그레이션(설정 파일이 아직 없을 때)에서도 쓴다.

require_once __DIR__ . '/raju-auth-client.php';

/** 이 프로그램이 따르는 연결 규칙의 최소 버전 */
const CM_RA_MIN_CONTRACT = 2;
const CM_RA_APP = 'cm';

/** raju-auth 표 앞글자와 주소. 설치 화면이 meta 에 적어 둔다. 없으면 au_ · /auth */
function cm_ra_settings(PDO $pdo, string $p): array
{
    $c = [];
    try {
        $st = $pdo->prepare("SELECT v FROM `{$p}meta` WHERE k = 'raju_auth'");
        $st->execute();
        $c = json_decode((string)$st->fetchColumn(), true) ?: [];
    } catch (Throwable) {
    }
    // 처음 설치할 때는 meta 에 적기 전에 마이그레이션이 돌므로 설치 화면이 정한 값을 쓴다.
    if (!$c && isset($GLOBALS['cm_ra_install'])) $c = $GLOBALS['cm_ra_install'];
    $prefix = (string)($c['prefix'] ?? 'au_');
    $url = (string)($c['url'] ?? '/auth');
    if (!preg_match('/^[a-z][a-z0-9]{0,14}_$/', $prefix)) $prefix = 'au_';
    if (!RajuAuthClient::isSafePath($url)) $url = '/auth';
    return ['prefix' => $prefix, 'url' => rtrim($url, '/')];
}

function cm_ra_save_settings(PDO $pdo, string $p, string $prefix, string $url): void
{
    $pdo->prepare("INSERT INTO `{$p}meta` (k, v) VALUES ('raju_auth', ?) ON DUPLICATE KEY UPDATE v = VALUES(v)")
        ->execute([json_encode(['prefix' => $prefix, 'url' => rtrim($url, '/')])]);
}

/** raju-auth 가 같은 DB 에 맞는 버전으로 있는지. 문제가 있으면 안내 글, 없으면 빈 글. */
function cm_ra_problem(PDO $pdo, string $auPrefix): string
{
    $d = RajuAuthClient::detect($pdo, $auPrefix);
    if (!$d['installed']) return "이 데이터베이스에서 raju-auth(통합 로그인, 표 앞글자 '{$auPrefix}')를 찾지 못했어요. 교적 관리는 raju-auth 가 먼저 설치되어 있어야 해요.";
    if ($d['contract'] < CM_RA_MIN_CONTRACT) return "raju-auth 의 연결 규칙 버전이 {$d['contract']} 이에요. 교적 관리는 " . CM_RA_MIN_CONTRACT . ' 이상이 필요하니 raju-auth 를 새 버전으로 올려 주세요.';
    return '';
}

/**
 * 교적 사용자(cm_users)를 raju-auth 계정과 잇는다. 아이디가 같으면 같은 사람으로 본다.
 * raju-auth 에 없는 교적 계정은 비밀번호 해시째 만든다(raju-auth 설치 때 가져오지 않은 경우). 체험 계정은 빼놓는다.
 * 백업을 되살린 뒤에도 다시 부르는데, 그때는 $create 를 false 로 주어 잇기만 한다(raju-auth 에서 지운 계정이 옛 비밀번호로 되살아나지 않게).
 * 몇 번 불러도 결과가 같다. @return int 새로 이은 수
 */
function cm_ra_link_accounts(PDO $pdo, string $cm, string $au, bool $create = true): int
{
    $c = 'COLLATE utf8mb4_unicode_ci';
    if ($create) $pdo->exec("INSERT INTO `{$au}accounts`
            (login_id, password_hash, name, phone, email, status, member_status, member_requested_at, person_id, member_verified_at, is_super, must_change_password, imported_from, created_at, last_login_at)
        SELECT u.login_id, u.password_hash, u.name, COALESCE(u.phone, ''), COALESCE(u.email, ''),
               IF(u.status = '정지', 'suspended', 'active'), IF(u.status = '승인 대기', 'requested', 'verified'),
               IF(u.status = '승인 대기', u.requested_at, NULL), u.person_id, IF(u.status = '승인 대기', NULL, COALESCE(u.decided_at, NOW())),
               u.is_super, u.must_change_password, 'cm', u.requested_at, u.last_login_at
          FROM `{$cm}users` u
         WHERE u.account_id IS NULL AND COALESCE(u.is_demo, 0) = 0 AND u.password_hash <> ''
           AND NOT EXISTS (SELECT 1 FROM `{$au}accounts` a WHERE a.login_id $c = u.login_id $c)");
    return $pdo->exec("UPDATE `{$cm}users` u JOIN `{$au}accounts` a ON a.login_id $c = u.login_id $c
        SET u.account_id = a.id WHERE u.account_id IS NULL AND COALESCE(u.is_demo, 0) = 0
          AND NOT EXISTS (SELECT 1 FROM (SELECT account_id FROM `{$cm}users` WHERE account_id IS NOT NULL) x WHERE x.account_id = a.id)");
}

/**
 * 교적 가입 승인·정지·최고관리자를 raju-auth 의 교적 사용 허가로 옮긴다 (처음 한 번).
 * 사용 → 허가, 승인 대기 → 신청, 정지 → 정지. 교적 최고관리자는 교적 책임자가 된다.
 */
function cm_ra_copy_grants(PDO $pdo, string $cm, string $au): int
{
    return $pdo->exec("INSERT IGNORE INTO `{$au}grants` (account_id, app_code, status, is_manager, requested_at, decided_at)
        SELECT u.account_id, '" . CM_RA_APP . "',
               CASE u.status WHEN '사용' THEN 'active' WHEN '정지' THEN 'suspended' ELSE 'requested' END,
               IF(u.status = '사용' AND u.is_super = 1, 1, 0), u.requested_at, u.decided_at
          FROM `{$cm}users` u WHERE u.account_id IS NOT NULL");
}

/** 교적을 raju-auth 프로그램 목록에 등록한다. $base 는 교적 폴더 주소(예: /cm) */
function cm_ra_register(PDO $pdo, string $au, string $base): void
{
    RajuAuthClient::register($pdo, $au, [
        'code' => CM_RA_APP,
        'name' => '교적 관리',
        'base_path' => $base . '/',
        'callback_path' => $base . '/api/v1/auth/callback',
        'required_level' => 2,
        'signup_mode' => 'approval',
        'sort_order' => 20,
        'version' => defined('CM_VERSION') ? CM_VERSION : '',
    ]);
}

// ===== API 안에서 쓰는 것 (설정 파일이 있을 때) =====

function ra_settings(): array
{
    static $s = null;
    return $s ??= cm_ra_settings(db(), cm_config()['prefix']);
}

function ra(): RajuAuthClient
{
    static $c = null;
    return $c ??= new RajuAuthClient(db(), ['app' => CM_RA_APP, 'prefix' => ra_settings()['prefix'], 'auth_url' => ra_settings()['url']]);
}

/**
 * raju-auth 에서 교적 사용 허가를 받았지만 교적 사용자 줄(cm_users)이 아직 없는 계정들.
 * 한 번도 교적에 들어오지 않았어도 관리자 › 사용자 설정에 올려 등급을 정할 수 있게 한다. 체험·정지 계정은 뺀다.
 * @return list<array<string, mixed>> ra()->account() 의 요약
 */
function cm_ra_unlisted(): array
{
    $au = ra_settings()['prefix'];
    $ids = db()->query("SELECT a.id FROM `{$au}accounts` a WHERE a.status = 'active' AND COALESCE(a.is_demo, 0) = 0
        AND NOT EXISTS (SELECT 1 FROM " . t('users') . ' u WHERE u.account_id = a.id) ORDER BY a.id')->fetchAll(PDO::FETCH_COLUMN);
    $out = [];
    foreach ($ids as $id) {
        $a = ra()->account((int)$id);
        if ($a && $a['can_use'] && !$a['is_demo']) $out[] = $a;
    }
    return $out;
}

/** 교적 화면의 첫 주소 (예: /cm/) */
function cm_app_home(): string
{
    return cm_script_base(2) . '/';
}
