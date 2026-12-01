<?php
declare(strict_types=1);

// raju-auth(통합 로그인)로 전환. 계정·비밀번호는 raju-auth 가 주인이고, cm_users 는 등급만 둔다.
//  1) raju-auth 가 같은 DB 에 맞는 버전으로 있는지 먼저 확인한다 (없으면 아무것도 바꾸지 않고 멈춘다).
//  2) cm_users 에 raju-auth 계정 번호(account_id)를 더하고, 아이디가 같은 계정과 잇는다.
//     raju-auth 설치 때 가져오지 않은 교적 계정은 비밀번호 해시째 raju-auth 에 만든다. 비밀번호는 그대로다.
//  3) password_hash·session_epoch·must_change_password·is_super 열은 한 버전 동안 남겨 둔다(되돌리기용). 더는 쓰지 않는다.
//  교적 사용 허가(가입 승인·정지·최고관리자)를 raju-auth 로 옮기는 일과 프로그램 등록은 설치 화면이 한다(폴더 주소가 필요해서).

require_once dirname(__DIR__) . '/api/lib/rajuauth.php';

return [
    function (PDO $pdo, string $p): void {
        $why = cm_ra_problem($pdo, cm_ra_settings($pdo, $p)['prefix']);
        if ($why !== '') throw new RuntimeException($why);
    },
    "ALTER TABLE `{p}users` ADD COLUMN account_id INT UNSIGNED NULL AFTER id, ADD UNIQUE KEY uniq_account (account_id)",
    "ALTER TABLE `{p}users` MODIFY password_hash VARCHAR(255) NOT NULL DEFAULT ''",
    function (PDO $pdo, string $p): void {
        cm_ra_link_accounts($pdo, $p, cm_ra_settings($pdo, $p)['prefix']);
    },
];
