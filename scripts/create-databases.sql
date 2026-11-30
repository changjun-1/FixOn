-- 로컬 MySQL 관리자 계정으로 실행하세요.
-- 기존 DB의 데이터는 삭제하지 않습니다.
CREATE DATABASE IF NOT EXISTS sample CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
-- 로컬 과제용 접속 비밀번호입니다.
CREATE USER IF NOT EXISTS 'fixon_user'@'localhost' IDENTIFIED BY '1234';
GRANT ALL PRIVILEGES ON sample.* TO 'fixon_user'@'localhost';
