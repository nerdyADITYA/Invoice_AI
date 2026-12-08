-- Aditya: separate database for the backend test suite, which drops and recreates all tables.
CREATE DATABASE IF NOT EXISTS invoice_ai_test;
GRANT ALL PRIVILEGES ON invoice_ai_test.* TO 'invoice_ai'@'%';
