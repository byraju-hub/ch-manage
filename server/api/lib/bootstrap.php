<?php
declare(strict_types=1);

// ch-manage API 공통 시작 파일. 모든 요청이 api/index.php 를 거쳐 여기로 온다.

const CM_VERSION = '0.2.0';
define('CM_API_DIR', dirname(__DIR__));
define('CM_ROOT', dirname(CM_API_DIR)); // 사이트 폴더 (예: /cm)
define('CM_DATA', CM_ROOT . '/data');   // 설정·업로드·로그. 웹에서 직접 열리지 않는다.

date_default_timezone_set('Asia/Seoul');
mb_internal_encoding('UTF-8');
ini_set('display_errors', '0');

require __DIR__ . '/http.php';
cm_security_headers();
require __DIR__ . '/db.php';
require __DIR__ . '/router.php';
require __DIR__ . '/util.php';
require __DIR__ . '/rajuauth.php';
require __DIR__ . '/auth.php';
require __DIR__ . '/data.php';
require __DIR__ . '/backup.php';
require __DIR__ . '/services.php';
require __DIR__ . '/finance.php';
require __DIR__ . '/dm.php';
require __DIR__ . '/dmextra.php';

/** 설치 때 만들어지는 설정(DB 접속 정보 등). 설치 전이면 null. */
function cm_config(): ?array
{
    static $c = false;
    if ($c === false) {
        $f = CM_DATA . '/config.php';
        $c = is_file($f) ? require $f : null;
    }
    return $c;
}

// 처리하지 못한 오류는 내용을 숨기고 기록만 남긴다.
set_exception_handler(function (Throwable $e): void {
    cm_log('error', $e->getMessage() . ' @ ' . basename($e->getFile()) . ':' . $e->getLine());
    if (!headers_sent()) {
        json_fail('server_error', '서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.', 500);
    }
});

function cm_log(string $level, string $message): void
{
    $line = date('Y-m-d H:i:s') . " [$level] " . str_replace("\n", ' ', $message) . "\n";
    @file_put_contents(CM_DATA . '/app.log', $line, FILE_APPEND | LOCK_EX);
}
