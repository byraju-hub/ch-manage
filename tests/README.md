# 시험 스크립트

운영 서버가 아니라 **내 컴퓨터**에서 돌리는 스크립트입니다. (시험 계정·자료는 모두 가짜입니다.)

## 서버 없이 바로 되는 시험

`npm test` 로 아래를 한꺼번에 돌립니다. 릴리스를 만들 때 GitHub 에서도 자동으로 돌아갑니다.

| 파일 | 하는 일 |
|---|---|
| `rules-test.mjs` | 재적·직분의 '지금 값'(서버 PHP 와 같은지도 비교), 음력 생일, 공휴일, 새해 설정, 이력 고치기, 연결이 끊겼을 때의 저장 |
| `member-import-test.mjs` | 교인 엑셀 읽기 |
| `society-test.mjs` | 전도회 이름 바꾸기 |
| `visit-order-test.mjs` | 심방 수정·삭제, 세대원 순서 |
| `dm-attendance-test.mjs` | 부서 관리에서 적은 출석 |

## 시험 사이트가 필요한 시험

raju-auth 저장소가 옆 폴더(`../raju-auth`)에 있어야 하고, PHP(gd 포함)와 MariaDB, Edge 가 필요합니다. 시험용 MariaDB 를 따로 띄우고, 접속 정보를 적은 파일(`[client]` 아래 user·password·host·port)을 알려 주세요.

1. `AU_TEST_DB_CNF=<접속 파일> CM_TEST_PORT=8297 php tests/raju-auth-flow.php`
   설치·업그레이드·통합 로그인·권한·저장·백업 되살리기·개인정보 정리를 처음부터 끝까지 확인합니다. 시험 사이트는 `tests/env/ra` 에 남습니다.
2. `BASE_PATH=/cm npm run build` 뒤에 `CM_TEST_PORT=8297 node tests/ui-check.mjs`
   실제 브라우저로 로그인해서 이력 고치기, 연결이 끊겼을 때, 주요 화면을 확인합니다. (1번을 먼저 돌려야 합니다.)

| 환경 변수 | 기본값 |
|---|---|
| `CM_PHP` | `C:/xampp/php/php.exe` |
| `CM_BROWSER` | `C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe` |
