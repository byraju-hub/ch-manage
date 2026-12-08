<?php
declare(strict_types=1);

// 예전(0.1.x) 비밀번호 값 지우기. 로그인은 raju-auth 가 맡으므로 교적의 password_hash 는 쓰지 않는다.
// 009 에서 raju-auth 계정과 이어진 줄(과 체험 줄)의 값을 비워, 이후의 교적 백업 파일에 비밀번호 정보가 들어가지 않게 한다.
return [
    "UPDATE `{p}users` SET password_hash = '', must_change_password = 0 WHERE account_id IS NOT NULL OR is_demo = 1",
];
