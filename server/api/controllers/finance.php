<?php
declare(strict_types=1);

// 재정 관리 연결: 재정 폴더 이름 설정. (재정으로 넘어갈 때의 로그인은 raju-auth 가 맡는다)

// 재정 폴더 이름·표 접두어 (최고관리자만)
route('GET', '/finance/config', function () {
    require_super();
    $c = finance_config();
    json_out($c + ['installed' => finance_installed()]);
});

route('PUT', '/finance/config', function () {
    require_super();
    $b = body();
    $path = trim(in_str($b, 'path', 50));
    $prefix = trim(in_str($b, 'prefix', 20));
    if ($path === '') $path = 'fm';
    if ($prefix === '') $prefix = 'fm_';
    if (!preg_match('/^[A-Za-z0-9_.\-]{1,50}$/', $path) || $path === '.' || $path === '..') json_fail('invalid', '폴더 이름은 영문, 숫자, - _ . 으로 적어 주세요.', 422);
    if (!preg_match('/^[a-z0-9_]{1,20}$/', $prefix)) json_fail('invalid', '표 접두어는 영문 소문자, 숫자, _ 로 적어 주세요. (예: fm_)', 422);
    meta_set('finance', json_encode(['path' => $path, 'prefix' => $prefix], JSON_UNESCAPED_UNICODE));
    audit('재정 연결 설정 변경');
    json_out(['path' => $path, 'prefix' => $prefix, 'installed' => finance_installed()]);
});
