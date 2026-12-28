<?php
// 교적 × raju-auth(통합 로그인) 연결 시험. 내 컴퓨터에서만 쓴다.
//   php tests/raju-auth-flow.php
// 필요한 것: raju-auth 저장소(기본 ../raju-auth, 또는 환경 변수 RAJU_AUTH_DIR), MariaDB,
//            DB 접속 파일(환경 변수 AU_TEST_DB_CNF, 기본 ../raju-auth/tests/env/db.cnf 의 [client])
// 하는 일:
//   A. 업그레이드: 예전 버전(v0.1.4) 교적을 설치해 계정을 만들고 → raju-auth 를 "교적 계정으로 시작"으로 설치 →
//      새 교적 파일을 덮어쓰고 /install/ 을 열어 → 기존 아이디·비밀번호·등급 그대로 들어가는지
//   B. 새로 설치: raju-auth → 교적 설치(통합 로그인 단계) → 최고관리자 입장 → 새 사람은 사용 허가 뒤 등급 대기 → 등급 지정
declare(strict_types=1);

$CM = dirname(__DIR__);
$RA = realpath(getenv('RAJU_AUTH_DIR') ?: $CM . '/../raju-auth');
$ENV = __DIR__ . '/env/ra';
$WWW = $ENV . '/www';
$PORT = (int)(getenv('CM_TEST_PORT') ?: 8097);
$BASE = "http://127.0.0.1:$PORT";
$DBNAME = 'cmratest';

$cnfFile = getenv('AU_TEST_DB_CNF') ?: $RA . '/tests/env/db.cnf';
if (!$RA || !is_file($cnfFile)) exit("raju-auth 저장소나 DB 접속 파일을 찾지 못했습니다. ($cnfFile)\n");
$cnf = parse_ini_file($cnfFile, true, INI_SCANNER_RAW)['client'];
$db = ['host' => $cnf['host'] ?? '127.0.0.1', 'port' => (int)($cnf['port'] ?? 3306), 'user' => $cnf['user'], 'pass' => $cnf['password'] ?? '', 'name' => $DBNAME];

function rrmdir(string $d): void
{
    if (!is_dir($d)) return;
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($d, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::CHILD_FIRST) as $f) {
        $f->isDir() ? rmdir($f->getPathname()) : unlink($f->getPathname());
    }
    rmdir($d);
}
function rcopy(string $from, string $to): void
{
    @mkdir($to, 0777, true);
    foreach (new RecursiveIteratorIterator(new RecursiveDirectoryIterator($from, FilesystemIterator::SKIP_DOTS), RecursiveIteratorIterator::SELF_FIRST) as $f) {
        $dest = $to . substr($f->getPathname(), strlen($from));
        $f->isDir() ? @mkdir($dest, 0777, true) : copy($f->getPathname(), $dest);
    }
}
function fresh_db(): PDO
{
    global $db, $DBNAME;
    $root = new PDO("mysql:host={$db['host']};port={$db['port']};charset=utf8mb4", $db['user'], $db['pass'], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $root->exec("DROP DATABASE IF EXISTS `$DBNAME`");
    $root->exec("CREATE DATABASE `$DBNAME` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    return pdo(true);
}
function pdo(bool $new = false): PDO
{
    global $db;
    static $p = null;
    if ($new) $p = null;
    return $p ??= new PDO("mysql:host={$db['host']};port={$db['port']};dbname={$db['name']};charset=utf8mb4", $db['user'], $db['pass'], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]);
}
/** 교적 서버 파일을 www/cm 에 놓는다 (data 폴더는 지키고 나머지는 바꾼다) */
function place_cm(string $serverDir): void
{
    global $WWW;
    foreach (['api', 'install', 'migrations'] as $d) {
        rrmdir("$WWW/cm/$d");
        rcopy("$serverDir/$d", "$WWW/cm/$d");
    }
    @mkdir("$WWW/cm/data", 0777, true);
}

// ---------- 시험 서버 ----------
rrmdir($WWW);
@mkdir($WWW, 0777, true);
file_put_contents($ENV . '/router.php', <<<'PHP'
<?php
// 시험용 라우터: /auth/* 는 raju-auth, /cm/api/* 는 교적 API (운영의 .htaccess 역할)
$u = rawurldecode((string)parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH));
$root = __DIR__ . '/www';
if (str_starts_with($u, '/auth/') && !str_starts_with($u, '/auth/install') && !str_starts_with($u, '/auth/assets')) {
    $_SERVER['SCRIPT_NAME'] = '/auth/index.php';
    $_SERVER['SCRIPT_FILENAME'] = $root . '/auth/index.php';
    chdir($root . '/auth');
    require $root . '/auth/index.php';
    return true;
}
if (preg_match('#^/cm/api/(?!index\.php)#', $u)) {
    $_SERVER['SCRIPT_NAME'] = '/cm/api/index.php';
    $_SERVER['SCRIPT_FILENAME'] = $root . '/cm/api/index.php';
    chdir($root . '/cm/api');
    require $root . '/cm/api/index.php';
    return true;
}
return false;
PHP);
$log = $ENV . '/server.log';
$srv = proc_open([PHP_BINARY, '-d', 'opcache.enable_cli=0', '-d', 'opcache.enable=0', '-S', "127.0.0.1:$PORT", '-t', $WWW, $ENV . '/router.php'], [0 => ['pipe', 'r'], 1 => ['file', $log, 'w'], 2 => ['file', $log, 'a']], $pipes);
register_shutdown_function(fn() => proc_terminate($srv));
for ($i = 0; $i < 50 && !@fsockopen('127.0.0.1', $PORT); $i++) usleep(100000);

// ---------- 도우미 ----------
$pass = 0;
$fail = 0;
function ok(bool $c, string $w, string $x = ''): void
{
    global $pass, $fail;
    if ($c) { $pass++; echo "  ✓ $w\n"; }
    else { $fail++; echo "  ✗ $w" . ($x !== '' ? "\n      " . mb_substr(preg_replace('/\s+/', ' ', strip_tags($x)), 0, 400) : '') . "\n"; }
}
final class Browser
{
    private string $jar;
    public string $csrf = '';
    public function __construct() { $this->jar = tempnam(sys_get_temp_dir(), 'cmjar'); }
    public function req(string $method, string $url, mixed $body = null, bool $json = false): array
    {
        global $BASE;
        $ch = curl_init(str_starts_with($url, 'http') ? $url : $BASE . $url);
        $h = [];
        if ($json) { $h[] = 'Content-Type: application/json'; if ($this->csrf) $h[] = 'X-CSRF-Token: ' . $this->csrf; }
        curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true, CURLOPT_FOLLOWLOCATION => false, CURLOPT_COOKIEJAR => $this->jar,
            CURLOPT_COOKIEFILE => $this->jar, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_TIMEOUT => 30, CURLOPT_HTTPHEADER => $h]);
        if ($body !== null) curl_setopt($ch, CURLOPT_POSTFIELDS, $json ? json_encode($body) : http_build_query($body));
        $res = (string)curl_exec($ch);
        $hs = curl_getinfo($ch, CURLINFO_HEADER_SIZE);
        preg_match('/^Location:\s*(.+)$/mi', substr($res, 0, $hs), $m);
        return ['status' => (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE), 'location' => trim($m[1] ?? ''), 'body' => substr($res, $hs)];
    }
    public function get(string $u): array { return $this->req('GET', $u); }
    public function submit(string $page, string $action, array $f): array
    {
        preg_match('/name="csrf" value="([^"]+)"/', $this->get($page)['body'], $m);
        return $this->req('POST', $action, $f + ['csrf' => $m[1] ?? '']);
    }
    public function follow(array $r): array
    {
        for ($i = 0; $i < 10 && $r['location'] !== '' && in_array($r['status'], [301, 302, 303], true); $i++) $r = $this->get($r['location']);
        return $r;
    }
    /** 교적 API (JSON). csrf 는 /auth/me 에서 받아 둔다. */
    public function api(string $method, string $path, ?array $body = null): array
    {
        $r = $this->req($method, '/cm/api/v1' . $path, $body, true);
        $j = json_decode($r['body'], true) ?: [];
        if (isset($j['data']['csrf'])) $this->csrf = $j['data']['csrf'];
        return ['status' => $r['status'], 'j' => $j, 'raw' => $r['body']];
    }
    public function me(): array { return $this->api('GET', '/auth/me'); }
    /** 교적 화면이 하는 일: /auth/me 가 user 없이 loginUrl 을 주면 그 주소로 가서 raju-auth 를 거쳐 돌아온다. */
    public function enterCm(): array
    {
        $me = $this->me();
        if (!empty($me['j']['data']['user'])) return $me;
        $this->follow($this->get($me['j']['data']['loginUrl']));
        return $this->me();
    }
    public function login(string $id, string $pw): array
    {
        return $this->submit('/auth/login', '/auth/login', ['act' => 'login', 'login_id' => $id, 'password' => $pw]);
    }
}
function install_raju(bool $import, string $adminPw = 'admin-pass-1'): array
{
    global $db, $DBNAME;
    $I = new Browser();
    global $WWW;
    $I->get('/auth/install/'); // raju-auth 0.7 부터: 설치 화면을 열면 생기는 확인 코드 파일의 글자를 적어야 한다
    $codeFile = "$WWW/auth/data/install-code.txt";
    $I->submit('/auth/install/', '/auth/install/', ['act' => 'check', 'code' => is_file($codeFile) ? trim((string)file_get_contents($codeFile)) : '']);
    $I->submit('/auth/install/', '/auth/install/', ['act' => 'db', 'host' => $db['host'] . ':' . $db['port'], 'name' => $DBNAME, 'user' => $db['user'], 'pass' => $db['pass'], 'prefix' => 'au_']);
    return $I->submit('/auth/install/', '/auth/install/', $import
        ? ['act' => 'install', 'mode' => 'import', 'site' => '시험교회']
        : ['act' => 'install', 'mode' => 'new', 'site' => '시험교회', 'aname' => '관리자', 'login' => 'admin', 'pw' => $adminPw, 'pw2' => $adminPw]);
}
/** 교적 설치 화면 1~3단계 */
function install_cm_until_step4(Browser $I): void
{
    global $db, $DBNAME;
    global $WWW;
    // 확인 코드는 화면을 처음 열 때 만들어진다. 코드를 묻지 않던 옛 판(0.1.x)은 이 칸을 무시한다.
    $I->req('GET', '/cm/install/');
    $codeFile = "$WWW/cm/data/install-code.txt";
    if (is_file($codeFile)) {
        $r = $I->submit('/cm/install/', '/cm/install/', ['act' => 'check', 'code' => 'wrong']);
        ok(str_contains($r['body'], '설치 확인 코드가 맞지 않아요'), '설치 확인 코드가 틀리면 설치를 시작할 수 없음', $r['body']);
    }
    $I->submit('/cm/install/', '/cm/install/', ['act' => 'check', 'code' => is_file($codeFile) ? trim((string)file_get_contents($codeFile)) : '']);
    $I->submit('/cm/install/', '/cm/install/', ['act' => 'db', 'host' => $db['host'] . ':' . $db['port'], 'name' => $DBNAME, 'user' => $db['user'], 'pass' => $db['pass'], 'prefix' => 'cm_']);
    $I->submit('/cm/install/', '/cm/install/', ['act' => 'church', 'church' => '시험교회', 'unit1' => '공동체', 'unit2' => '소그룹']);
}

// ================= A. 사용 중인 교회 업그레이드 =================
// 업그레이드 전 판: raju-auth 로 바꾸기 전의 마지막 릴리스 (환경 변수 CM_OLD_REF 로 바꿀 수 있다)
$OLD_REF = getenv('CM_OLD_REF') ?: 'v0.1.4';
echo "\nA. 업그레이드 ($OLD_REF 교적 → raju-auth → 새 교적)\n";
fresh_db();
$old = $ENV . '/old';
rrmdir($old);
@mkdir($old, 0777, true);
exec('git -C ' . escapeshellarg($CM) . ' archive --format=zip -o ' . escapeshellarg("$old/main.zip") . ' ' . escapeshellarg($OLD_REF) . ' server', $o, $rc);
$zip = new ZipArchive();
if ($rc === 0 && $zip->open("$old/main.zip") === true) { $zip->extractTo($old); $zip->close(); }
ok($rc === 0 && is_dir("$old/server/api"), '예전 버전 교적 파일 꺼내기');
if (!is_dir("$old/server/api")) exit(1);
rcopy($RA . '/server', "$WWW/auth");
place_cm("$old/server");

$I = new Browser();
install_cm_until_step4($I);
$r = $I->submit('/cm/install/', '/cm/install/', ['act' => 'install', 'login' => 'pastor', 'aname' => '김목사', 'pw' => 'pastor-pass-1', 'pw2' => 'pastor-pass-1']);
ok(str_contains($r['body'], '설치가 끝났어요'), '예전 버전 교적 설치 (최고관리자 pastor)', $r['body']);

$P = new Browser();
$P->me();
$r = $P->api('POST', '/auth/login', ['loginId' => 'pastor', 'password' => 'pastor-pass-1']);
ok(($r['j']['data']['user']['is_super'] ?? false) === true, '예전 버전에서 pastor 로그인', $r['raw']);
$X = new Browser();
$X->me();
foreach ([['office', '이사무', 'office-pass-1'], ['leader1', '박인도', 'leader-pass-1'], ['waiting', '대기중', 'waiting-pass-1'], ['stopped', '정지됨', 'stopped-pass-1']] as [$lid, $nm, $pw]) {
    $X->api('POST', '/auth/signup', ['loginId' => $lid, 'name' => $nm, 'password' => $pw, 'phone' => '', 'email' => '']);
}
$ids = [];
foreach (pdo()->query('SELECT id, login_id FROM cm_users') as $u) $ids[$u['login_id']] = (int)$u['id'];
$P->api('POST', "/users/{$ids['office']}/approve", ['grade' => 'B']);
$P->api('POST', "/users/{$ids['leader1']}/approve", ['grade' => 'D']);
$P->api('POST', "/users/{$ids['stopped']}/approve", ['grade' => 'C']);
$P->api('POST', "/users/{$ids['stopped']}/status", ['status' => '정지']);
$grades = pdo()->query('SELECT login_id, status, grade FROM cm_users ORDER BY id')->fetchAll(PDO::FETCH_UNIQUE);
ok(($grades['office']['grade'] ?? '') === 'B' && ($grades['waiting']['status'] ?? '') === '승인 대기' && ($grades['stopped']['status'] ?? '') === '정지', '계정 5개 준비 (B · D · 승인 대기 · 정지)', json_encode($grades, JSON_UNESCAPED_UNICODE));

// 되살리기 시험에 쓸 예전 버전의 백업 (비밀번호 값이 들어 있다)
$P->api('POST', '/backup/run', []);
$oldBackups = glob("$WWW/cm/data/backups/*.cmbak") ?: [];
ok(count($oldBackups) === 1 && str_contains((string)implode('', gzfile($oldBackups[0])), '"password_hash":"$2y$'), '예전 버전에서 백업 만들기 (비밀번호 값 포함)', implode(',', $oldBackups));
$oldName = basename($oldBackups[0] ?? '');

// raju-auth 를 교적 계정으로 시작
$r = install_raju(true);
ok(str_contains($r['body'], '설치가 끝났습니다'), 'raju-auth 를 "교적 계정으로 시작"으로 설치', $r['body']);
ok((int)pdo()->query("SELECT COUNT(*) FROM au_accounts WHERE imported_from = 'cm'")->fetchColumn() === 5, '교적 계정 5개를 가져옴');

// 새 교적 파일을 덮어쓰고 설치 화면을 연다
place_cm($CM . '/server');
$r = (new Browser())->get('/cm/install/');
ok(str_contains($r['body'], '데이터베이스를 새 버전으로 바꿨어요') && !str_contains($r['body'], 'class="err"'), '새 교적 파일을 덮어쓰고 /install/ 을 열면 구조 변경', $r['body']);
ok((int)pdo()->query('SELECT COUNT(*) FROM cm_users WHERE account_id IS NULL')->fetchColumn() === 0, '교적 사용자 모두 raju-auth 계정과 이어짐');
$g = pdo()->query("SELECT a.login_id, g.status, g.is_manager FROM au_grants g JOIN au_accounts a ON a.id = g.account_id WHERE g.app_code = 'cm'")->fetchAll(PDO::FETCH_UNIQUE);
ok(($g['pastor']['status'] ?? '') === 'active' && ($g['pastor']['is_manager'] ?? 0) == 1 && ($g['office']['status'] ?? '') === 'active'
    && ($g['waiting']['status'] ?? '') === 'requested' && ($g['stopped']['status'] ?? '') === 'suspended', '가입 승인·대기·정지·최고관리자가 교적 사용 허가로 옮겨짐', json_encode($g));
ok((int)pdo()->query("SELECT COUNT(*) FROM au_apps WHERE code = 'cm' AND base_path = '/cm/' AND callback_path = '/cm/api/v1/auth/callback'")->fetchColumn() === 1, '교적이 raju-auth 프로그램 목록에 등록됨');
ok(str_contains((new Browser())->get('/cm/install/')['body'], '이미 설치되어') , '설치 화면을 다시 열어도 그대로');
ok((int)pdo()->query("SELECT COUNT(*) FROM cm_users WHERE password_hash <> ''")->fetchColumn() === 0, '업그레이드 뒤 교적에 예전 비밀번호 값이 남지 않음');

$O = new Browser();
$r = $O->me();
ok(array_key_exists('user', $r['j']['data'] ?? []) && $r['j']['data']['user'] === null && str_starts_with($r['j']['data']['loginUrl'] ?? '', '/auth/login?app=cm'), '로그인 전: 교적은 raju-auth 로그인 주소를 알려 줌', $r['raw']);
$O->login('office', 'office-pass-1');
$r = $O->enterCm();
$u = $r['j']['data']['user'] ?? [];
ok(($u['grade'] ?? '') === 'B' && ($u['status'] ?? '') === '사용' && ($u['is_super'] ?? true) === false, '기존 아이디·비밀번호로 raju-auth 로그인 → 교적 B 등급 그대로', $r['raw']);
ok($O->api('GET', '/bootstrap')['status'] === 200, '교적 자료를 받음');
$r = $O->api('POST', '/auth/logout', []);
ok(($r['j']['data']['url'] ?? '') === '/auth/logout?app=cm', '교적 로그아웃은 raju-auth 로그아웃 주소를 돌려줌', $r['raw']);

$PP = new Browser();
$PP->login('pastor', 'pastor-pass-1');
$u = $PP->enterCm()['j']['data']['user'] ?? [];
ok(($u['is_super'] ?? false) === true, '교적 최고관리자는 그대로 최고관리자');
$L = new Browser();
$L->login('leader1', 'leader-pass-1');
$r = $L->enterCm();
ok(($r['j']['data']['user']['grade'] ?? '') === 'D' && $L->api('GET', '/bootstrap')['status'] === 403 && $L->api('GET', '/leader/groups')['status'] === 200, '소그룹 인도자(D)는 출석 화면만', $r['raw']);
$W = new Browser();
$W->login('waiting', 'waiting-pass-1');
$r = $W->get('/auth/login?app=cm&return=/cm/');
ok(str_contains($r['body'], '사용 허가 필요') || str_contains($r['body'], '확인하고 있습니다') || str_contains($r['body'], '교인 확인'), '승인 대기였던 계정은 raju-auth 에서 막힘', $r['body']);
$S = new Browser();
$r = $S->login('stopped', 'stopped-pass-1');
ok(str_contains($r['body'], '정지된 계정'), '정지였던 계정은 로그인 불가', $r['body']);

// 한 곳에서 로그아웃하면 교적도 끝남
$PP->submit('/auth/logout', '/auth/logout', []);
$r = $PP->me();
ok(array_key_exists('user', $r['j']['data'] ?? []) && $r['j']['data']['user'] === null, 'raju-auth 에서 로그아웃하면 교적 세션도 바로 끝남', $r['raw']);

// 예전 백업 되살리기: raju-auth 에서 지운 계정을 되살리지 않고, 비밀번호 값을 남기지 않는다
pdo()->exec("DELETE g FROM au_grants g JOIN au_accounts a ON a.id = g.account_id WHERE a.login_id = 'office'");
pdo()->exec("DELETE FROM au_accounts WHERE login_id = 'office'");
$R = new Browser();
$R->login('pastor', 'pastor-pass-1');
$R->enterCm();
$r = $R->api('POST', '/backup/restore', ['source' => "saved:$oldName"]);
ok($r['status'] === 200, '예전 버전의 백업 되살리기', $r['raw']);
ok((int)pdo()->query("SELECT COUNT(*) FROM au_accounts WHERE login_id = 'office'")->fetchColumn() === 0, '지운 계정은 다시 만들지 않음');
$o = pdo()->query("SELECT grade, status, account_id, password_hash FROM cm_users WHERE login_id = 'office'")->fetch();
ok($o && $o['grade'] === null && $o['account_id'] === null && $o['password_hash'] === '', '이어지지 않은 줄은 등급과 비밀번호 값을 비움', json_encode($o, JSON_UNESCAPED_UNICODE));
ok((int)pdo()->query("SELECT COUNT(*) FROM cm_users WHERE password_hash <> ''")->fetchColumn() === 0, '되살린 뒤에도 비밀번호 값이 없음');
ok((int)pdo()->query("SELECT COUNT(*) FROM cm_users WHERE login_id IN ('pastor','leader1') AND account_id IS NOT NULL AND grade IS NOT NULL")->fetchColumn() === 2, '남은 계정은 다시 이어지고 등급 유지');
$R2 = new Browser();
$R2->login('pastor', 'pastor-pass-1');
ok(($R2->enterCm()['j']['data']['user']['is_super'] ?? false) === true, '되살린 뒤 최고관리자 로그인');

// ================= B. 새로 설치 =================
echo "\nB. 새로 설치 (raju-auth → 교적)\n";
fresh_db();
rrmdir("$WWW/auth");
rrmdir("$WWW/cm");
rcopy($RA . '/server', "$WWW/auth");
place_cm($CM . '/server');
$r = install_raju(false);
ok(str_contains($r['body'], '설치가 끝났습니다'), 'raju-auth 설치 (새 최고관리자 admin)', $r['body']);

$I = new Browser();
install_cm_until_step4($I);
$r = $I->submit('/cm/install/', '/cm/install/', ['act' => 'install', 'au_prefix' => 'zz_', 'auth_url' => '/auth']);
ok(str_contains(html_entity_decode($r['body'], ENT_QUOTES), "raju-auth(통합 로그인, 표 앞글자 'zz_')를 찾지 못했어요"), '틀린 앞글자면 설치하지 않고 안내', $r['body']);
ok((int)pdo()->query("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME LIKE 'cm\\_%'")->fetchColumn() === 0, '그때는 교적 표를 만들지 않음');
$r = $I->submit('/cm/install/', '/cm/install/', ['act' => 'install', 'au_prefix' => 'au_', 'auth_url' => '/auth']);
ok(str_contains($r['body'], '설치가 끝났어요'), '교적 설치 (통합 로그인 연결)', $r['body']);

$A = new Browser();
$A->login('admin', 'admin-pass-1');
$u = $A->enterCm()['j']['data']['user'] ?? [];
ok(($u['is_super'] ?? false) === true && ($u['status'] ?? '') === '사용', 'raju-auth 최고관리자는 교적 최고관리자로 바로 들어감');
$r = $A->me();
ok(($r['j']['data']['user']['grade'] ?? '') === 'A' && ($r['j']['data']['perms']['visit'] ?? false) === true, '첫 최고관리자는 A 등급 (심방·특이사항 가능)', $r['raw']);
$gid = '44444444-4444-4444-4444-444444444444';
$r = $A->api('POST', '/sync', ['ops' => [['t' => 'groupNotes', 'id' => $gid, 'set' => ['body' => '시험', 'date' => '2026-12-01', 'author' => '관리자', 'person_id' => null, 'small_group' => null]]]]);
ok(!str_contains($r['raw'], '권한이 없습니다'), '샘플에 들어 있는 소그룹 특이사항을 저장할 권한이 있음', $r['raw']);

$N = new Browser();
$N->submit('/auth/signup', '/auth/signup', ['agree' => '1', 'login_id' => 'newbie', 'name' => '새교인', 'password' => 'newbie-pass-1', 'password2' => 'newbie-pass-1', 'member' => '1']);
$nid = (int)pdo()->query("SELECT id FROM au_accounts WHERE login_id = 'newbie'")->fetchColumn();
$A->submit("/auth/admin/account?id=$nid", "/auth/admin/account?id=$nid", ['act' => 'member_verify', 'person_id' => '']);
$A->submit("/auth/admin/account?id=$nid", "/auth/admin/account?id=$nid", ['act' => 'grant_active', 'app' => 'cm']);
$r = $N->enterCm();
ok(($r['j']['data']['user']['status'] ?? '') === '승인 대기', '교적 사용 허가를 받고 처음 들어오면 등급 대기', $r['raw']);
ok($N->api('GET', '/bootstrap')['status'] === 403, '등급 전에는 교적 자료를 받지 못함');
$r = $A->api('GET', '/users');
$cmId = '';
foreach ($r['j']['data']['users'] ?? [] as $x) if ($x['login_id'] === 'newbie') $cmId = $x['id'];
ok($cmId !== '', '관리자의 사용자 목록에 나타남', $r['raw']);
$A->api('POST', "/users/$cmId/approve", ['grade' => 'C']);
$r = $N->me();
ok(($r['j']['data']['user']['grade'] ?? '') === 'C' && ($r['j']['data']['user']['status'] ?? '') === '사용' && $N->api('GET', '/bootstrap')['status'] === 200, '등급 C 를 정하면 바로 씀');
ok($N->api('POST', '/users/' . $cmId . '/grade', ['grade' => 'A'])['status'] === 403, '일반 사용자는 등급을 못 바꿈');
$S2 = new Browser();
$S2->submit('/auth/signup', '/auth/signup', ['agree' => '1', 'login_id' => 'second', 'name' => '둘째관리', 'password' => 'second-pass-1', 'password2' => 'second-pass-1']);
$sid2 = (int)pdo()->query("SELECT id FROM au_accounts WHERE login_id = 'second'")->fetchColumn();
$A->submit("/auth/admin/account?id=$sid2", "/auth/admin/account?id=$sid2", ['act' => 'super_set']);
$u2 = $S2->enterCm()['j']['data']['user'] ?? [];
ok(($u2['is_super'] ?? false) === true && array_key_exists('grade', $u2) && $u2['grade'] === null, '그 뒤의 최고관리자는 A 등급이 자동으로 붙지 않음', json_encode($u2, JSON_UNESCAPED_UNICODE));

// 사용 허가를 거두면 교적에서 바로 끝남
$A->submit("/auth/admin/account?id=$nid", "/auth/admin/account?id=$nid", ['act' => 'grant_suspend', 'app' => 'cm']);
$r = $N->me();
ok(array_key_exists('user', $r['j']['data'] ?? []) && $r['j']['data']['user'] === null && ($r['j']['data']['loginReason'] ?? '') === 'forbidden', 'raju-auth 에서 교적 사용을 정지하면 바로 끝나고, raju-auth 첫 화면으로 안내', $r['raw']);
ok(!in_array('newbie', array_column($A->api('GET', '/users')['j']['data']['users'] ?? [], 'login_id'), true), '사용자 목록에서도 빠짐');

// ----- 저장: 세대 번호 겹침 · 사진 바꾸기 · 묶음이 거절될 때 사진 지키기 -----
$uuid = fn(int $n) => sprintf('55555555-5555-4555-8555-%012d', $n);
$sync = fn(array $ops) => $A->api('POST', '/sync', ['ops' => $ops]);
$png = fn(int $c) => (function () use ($c) { $im = imagecreatetruecolor(4, 4); imagefill($im, 0, 0, $c); ob_start(); imagepng($im); return 'data:image/png;base64,' . base64_encode((string)ob_get_clean()); })();
$photos = fn() => array_map('basename', glob("$WWW/cm/data/uploads/photos/*") ?: []);
$r = $sync([['t' => 'households', 'id' => $uuid(1), 'set' => ['no' => 'H-001']]]);
ok($r['status'] === 200 && ($r['j']['data']['refresh'] ?? null) === false, '세대 저장', $r['raw']);
$r = $sync([['t' => 'households', 'id' => $uuid(2), 'set' => ['no' => 'H-001']]]);
ok($r['status'] === 200 && ($r['j']['data']['refresh'] ?? null) === true && pdo()->query("SELECT no FROM cm_households WHERE id = '{$uuid(2)}'")->fetchColumn() === 'H-002', '두 사람이 같은 세대 번호로 저장하면 뒤의 것에 다음 번호', $r['raw']);
$person = $uuid(10);
if (function_exists('imagecreatetruecolor')) {
    $r = $sync([['t' => 'people', 'id' => $person, 'set' => ['name' => '사진인', 'photo' => $png(0xff0000)]]]);
    $first = $photos();
    ok($r['status'] === 200 && count($first) === 1, '사진 저장', $r['raw']);
    $r = $sync([['t' => 'people', 'id' => $person, 'set' => ['photo' => $png(0x00ff00)]], ['t' => 'people', 'id' => $uuid(11), 'set' => ['name' => '']]]);
    ok($r['status'] === 422 && $photos() === $first, '묶음이 거절되면 예전 사진이 그대로 남음', $r['raw'] . json_encode($photos()));
    $r = $sync([['t' => 'people', 'id' => $person, 'set' => ['photo' => $png(0x0000ff)]]]);
    ok($r['status'] === 200 && count($photos()) === 1 && $photos() !== $first, '사진을 바꾸면 예전 파일은 지워짐', $r['raw'] . json_encode($photos()));
} else {
    echo "(gd 가 없어 사진 시험은 건너뜀)\n";
    $sync([['t' => 'people', 'id' => $person, 'set' => ['name' => '사진인']]]);
}

// ----- 백업 되살리기: 이 서버의 연결 정보와 증명서 번호를 지킨다 -----
pdo()->exec("INSERT INTO cm_meta (k, v) VALUES ('cert_seq_2026', '3') ON DUPLICATE KEY UPDATE v = '3'");
$r = $A->api('POST', '/backup/run', []);
$bk = basename((string)(glob("$WWW/cm/data/backups/cm-manual-*")[0] ?? ''));
ok($r['status'] === 200 && $bk !== '', '백업 보관', $r['raw']);
$ver = (int)pdo()->query("SELECT v FROM cm_meta WHERE k = 'data_version'")->fetchColumn();
pdo()->exec("UPDATE cm_meta SET v = '9' WHERE k = 'cert_seq_2026'");
pdo()->exec("INSERT INTO cm_meta (k, v) VALUES ('int_solapi', 'KEEP'), ('dm_prefix', 'keep_') ON DUPLICATE KEY UPDATE v = VALUES(v)");
$linkNow = pdo()->query("SELECT v FROM cm_meta WHERE k = 'raju_auth'")->fetchColumn();
$sync([['t' => 'people', 'id' => $person, 'set' => ['name' => '바뀐이름']]]);
$logs = (int)pdo()->query('SELECT COUNT(*) FROM cm_access_log')->fetchColumn();
$r = $A->api('POST', '/backup/restore', ['source' => "saved:$bk"]);
ok($r['status'] === 200, '백업 되살리기', $r['raw']);
$meta = pdo()->query('SELECT k, v FROM cm_meta')->fetchAll(PDO::FETCH_KEY_PAIR);
ok(pdo()->query("SELECT name FROM cm_people WHERE id = '$person'")->fetchColumn() === '사진인', '교인 자료는 백업 때로 돌아감');
ok($meta['cert_seq_2026'] === '9', '증명서 번호는 뒤로 돌아가지 않음', json_encode($meta));
ok(($meta['int_solapi'] ?? '') === 'KEEP' && ($meta['dm_prefix'] ?? '') === 'keep_' && $meta['raju_auth'] === $linkNow, '외부 서비스 키와 다른 프로그램 연결은 지금 것을 지킴');
ok((int)$meta['data_version'] > $ver, '자료 버전은 앞으로만 감', json_encode([$ver, $meta['data_version']]));
ok((int)pdo()->query('SELECT COUNT(*) FROM cm_access_log')->fetchColumn() >= $logs, '되살려도 접속 기록은 줄지 않음');
$u = $A->enterCm()['j']['data']['user'] ?? [];
ok(($u['is_super'] ?? false) === true && ($u['grade'] ?? '') === 'A', '되살린 뒤 같은 아이디로 다시 이어짐', json_encode($u, JSON_UNESCAPED_UNICODE));
pdo()->exec("DELETE FROM cm_meta WHERE k IN ('int_solapi', 'dm_prefix')");

// ----- 개인정보 정리 -----
$g = $uuid(20); $k = $uuid(21);
$r = $sync([
    ['t' => 'people', 'id' => $g, 'set' => ['name' => '떠난이', 'phone' => '010-0000-0001']], ['t' => 'people', 'id' => $k, 'set' => ['name' => '돌아온이', 'phone' => '010-0000-0002']],
    ['t' => 'statusEvents', 'id' => $uuid(22), 'set' => ['person_id' => $g, 'kind' => '전출', 'event_date' => '2010-01-01']],
    ['t' => 'statusEvents', 'id' => $uuid(23), 'set' => ['person_id' => $k, 'kind' => '전출', 'event_date' => '2010-01-01']],
    ['t' => 'statusEvents', 'id' => $uuid(24), 'set' => ['person_id' => $k, 'kind' => '복적']],
    ['t' => 'visits', 'id' => $uuid(25), 'set' => ['person_id' => $g, 'visit_date' => '2009-01-01', 'kind' => '일반', 'method' => '대면', 'pastor' => '김목사', 'content' => '병문안']],
    ['t' => 'events', 'id' => $uuid(26), 'set' => ['kind' => '성도', 'date' => '2009-01-02', 'title' => '수술', 'person_id' => $g]],
    ['t' => 'consents', 'id' => $uuid(27), 'set' => ['person_id' => $g, 'kind' => '교적 등록', 'policy_version' => '1', 'consent_date' => '2009-01-01', 'method' => '서면', 'guardian_name' => '보호자']],
]);
ok($r['status'] === 200, '정리 시험 자료 저장', $r['raw']);
$r = $A->api('POST', '/retention/run', []);
$row = pdo()->query("SELECT name, phone, purged_on FROM cm_people WHERE id = '$g'")->fetch(PDO::FETCH_ASSOC);
ok($r['status'] === 200 && $row['name'] === '떠난이' && $row['phone'] === null && $row['purged_on'] !== null, '전출 5년이 지난 교인의 인적사항을 지우고 이름은 남김', $r['raw']);
ok((int)pdo()->query("SELECT (SELECT COUNT(*) FROM cm_visits WHERE person_id = '$g') + (SELECT COUNT(*) FROM cm_events WHERE person_id = '$g') + (SELECT COUNT(*) FROM cm_consents WHERE person_id = '$g' AND guardian_name IS NOT NULL)")->fetchColumn() === 0, '심방 기록·성도 일정·보호자 이름도 지움');
ok(pdo()->query("SELECT phone FROM cm_people WHERE id = '$k'")->fetchColumn() === '010-0000-0002', '날짜 모르는 복적으로 돌아온 교인은 지우지 않음');
ok(count(glob("$WWW/cm/data/backups/cm-purge-*") ?: []) === 1 && count(glob("$WWW/cm/data/backups/cm-pre-*") ?: []) === 1, '정리 직전 보관본은 되살리기 직전 보관본과 따로 둠');

$r = $A->req('GET', '/cm/api/v1/backup/download');
ok($r['status'] === 200 && str_starts_with($r['body'], "\x1f\x8b") && !glob("$WWW/cm/data/backups/dl-*"), '백업 내려받기, 임시 파일이 남지 않음');

// ----- 소그룹 인도자 화면: 지금 재적·직분 규칙 -----
$gid = $uuid(30);
$people = [[31, '인도자', [['등록', '2020-01-01']], [['권사', '시무', '2000-01-01'], ['권사', '은퇴', '2020-01-01']]], [32, '떠난교인', [['등록', '2020-01-01'], ['전출', null]], []], [33, '남은교인', [['등록', '2020-01-01']], []]];
$ops = [];
foreach ($people as [$n, $name, $sts, $ofs]) {
    $ops[] = ['t' => 'people', 'id' => $uuid($n), 'set' => ['name' => $name]];
    foreach ($sts as $i => $x) $ops[] = ['t' => 'statusEvents', 'id' => $uuid($n * 100 + $i), 'set' => ['person_id' => $uuid($n), 'kind' => $x[0], 'event_date' => $x[1]]];
    foreach ($ofs as $i => $x) $ops[] = ['t' => 'officeTerms', 'id' => $uuid($n * 100 + 50 + $i), 'set' => ['person_id' => $uuid($n), 'office' => $x[0], 'rank_status' => $x[1], 'start_date' => $x[2]]];
}
$r = $sync($ops);
$cid = (string)pdo()->query('SELECT id FROM cm_communities LIMIT 1')->fetchColumn();
if ($cid === '') { $cid = 'c1'; pdo()->exec("INSERT INTO cm_communities (id, name) VALUES ('c1', '시험공동체')"); }
pdo()->exec("INSERT INTO cm_small_groups (id, community_id, name, leader_id) VALUES ('$gid', '$cid', '시험소그룹', '{$uuid(31)}')");
foreach ([31, 32, 33] as $n) pdo()->exec("INSERT INTO cm_person_groups (person_id, small_group_id) VALUES ('{$uuid($n)}', '$gid')");
pdo()->exec("UPDATE au_accounts SET is_super = 0 WHERE login_id = 'second'");
$A->submit("/auth/admin/account?id=$sid2", "/auth/admin/account?id=$sid2", ['act' => 'member_verify', 'person_id' => '']);
$A->submit("/auth/admin/account?id=$sid2", "/auth/admin/account?id=$sid2", ['act' => 'grant_active', 'app' => 'cm']);
$S2->enterCm();
pdo()->exec("UPDATE cm_users SET person_id = '{$uuid(31)}', grade = 'D' WHERE login_id = 'second'");
pdo()->exec("UPDATE au_accounts SET person_id = '{$uuid(31)}' WHERE login_id = 'second'"); // 교인 연결은 raju-auth 의 값이 기준
$g = $S2->api('GET', '/leader/groups');
$sun = $g['j']['data']['sundays'][0] ?? '';
$r = $S2->api('GET', "/leader/roster?group=$gid&sunday=" . (is_array($sun) ? ($sun['date'] ?? '') : $sun));
ok($r['status'] === 200 && str_contains($r['raw'], '남은교인') && !str_contains($r['raw'], '떠난교인') && str_contains($r['raw'], '은퇴'), '인도자 명단: 날짜 모르는 전출은 빠지고, 은퇴한 직분으로 나옴', $g['raw'] . $r['raw']);

// 화면이 저절로 보내는 확인은 '쓰는 중'으로 세지 않는다
$active = fn() => (string)pdo()->query("SELECT MIN(s.l2_active_at) FROM au_sessions s JOIN au_accounts a ON a.id = s.account_id WHERE a.login_id = 'admin'")->fetchColumn();
pdo()->exec("UPDATE au_sessions s JOIN au_accounts a ON a.id = s.account_id SET s.l2_active_at = NOW() - INTERVAL 10 MINUTE WHERE a.login_id = 'admin'");
$before = $active();
$r = $A->api('GET', '/version?idle=1');
ok($r['status'] === 200 && $active() === $before, '저절로 보내는 확인은 30분 시간을 새로 세지 않음', $r['raw']);
$r = $A->api('GET', '/version');
ok($r['status'] === 200 && $active() > $before, '직접 쓰면 시간을 새로 셈', $r['raw']);

// 보안 수준 2: 30분 쓰지 않으면 401 + 다시 확인할 주소
pdo()->exec("UPDATE au_sessions s JOIN au_accounts a ON a.id = s.account_id SET s.l2_active_at = NOW() - INTERVAL 31 MINUTE WHERE a.login_id = 'admin'");
$r = $A->api('GET', '/bootstrap');
ok($r['status'] === 401 && ($r['j']['error']['code'] ?? '') === 'reauth' && str_contains($r['j']['error']['url'] ?? '', 'app=cm'), '30분 쓰지 않으면 401 reauth 와 raju-auth 주소', $r['raw']);
// 백업 되살리기는 보안 수준 3(지금은 2와 같음)
$r = $A->api('POST', '/backup/restore', ['source' => 'x']);
ok($r['status'] === 401, '되살리기는 최근 비밀번호 확인이 필요', $r['raw']);

$err = @file_get_contents("$WWW/cm/data/app.log") ?: '';
ok($err === '', '교적 서버 오류 기록 없음', $err);
$err = @file_get_contents("$WWW/auth/data/app.log") ?: '';
ok($err === '', 'raju-auth 서버 오류 기록 없음', $err);

echo "\n통과 $pass · 실패 $fail\n";
exit($fail ? 1 : 0);
