-- npm test를 실행하는 경우에만, 기본 설치 후 로컬 MySQL 관리자 계정으로 실행하세요.
CREATE DATABASE IF NOT EXISTS fixon_test CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
GRANT ALL PRIVILEGES ON fixon_test.* TO 'fixon_user'@'localhost';
