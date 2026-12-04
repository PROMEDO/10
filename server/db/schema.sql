-- Reference MySQL 8.0 / MariaDB schema for Menu Plus (u542404421_menuplus_db)
-- All tables use InnoDB + utf8mb4_unicode_ci and support both indexed relational columns
-- and a flexible LONGTEXT JSON `data` column for nested menu/order/store settings.

CREATE TABLE IF NOT EXISTS `restaurants` (
  `id` VARCHAR(128) NOT NULL,
  `rid` VARCHAR(128) NULL,
  `n` VARCHAR(255) NULL,
  `ow` VARCHAR(255) NULL,
  `ph` VARCHAR(64) NULL,
  `p` VARCHAR(128) NULL,
  `e` VARCHAR(64) NULL,
  `a` TINYINT(1) NOT NULL DEFAULT 1,
  `done` TINYINT(1) NOT NULL DEFAULT 0,
  `o` INT NOT NULL DEFAULT 0,
  `v` INT NOT NULL DEFAULT 0,
  `slug` VARCHAR(128) NULL,
  `subdomain` VARCHAR(128) NULL,
  `parent_rid` VARCHAR(128) NULL,
  `data` LONGTEXT NULL,
  `updated_at` VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_restaurants_slug` (`slug`),
  KEY `idx_restaurants_subdomain` (`subdomain`),
  KEY `idx_restaurants_active` (`a`),
  KEY `idx_restaurants_parent` (`parent_rid`),
  KEY `idx_restaurants_ph` (`ph`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `accounts` (
  `id` VARCHAR(128) NOT NULL,
  `rid` VARCHAR(128) NULL,
  `u` VARCHAR(255) NULL,
  `n` VARCHAR(255) NULL,
  `em` VARCHAR(255) NULL,
  `ph` VARCHAR(64) NULL,
  `pw` VARCHAR(512) NULL,
  `r` VARCHAR(64) NULL,
  `active` TINYINT(1) NOT NULL DEFAULT 1,
  `admin` TINYINT(1) NOT NULL DEFAULT 0,
  `data` LONGTEXT NULL,
  `updated_at` VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_accounts_rid` (`rid`),
  KEY `idx_accounts_email` (`em`),
  KEY `idx_accounts_phone` (`ph`),
  KEY `idx_accounts_role` (`r`),
  KEY `idx_accounts_active` (`active`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `menu_categories` (
  `id` VARCHAR(128) NOT NULL,
  `rid` VARCHAR(128) NULL,
  `n` VARCHAR(255) NULL,
  `o` INT NOT NULL DEFAULT 0,
  `a` TINYINT(1) NOT NULL DEFAULT 1,
  `data` LONGTEXT NULL,
  `updated_at` VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_menu_categories_rid` (`rid`),
  KEY `idx_menu_categories_active` (`a`),
  KEY `idx_menu_categories_order` (`o`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `menu_items` (
  `id` VARCHAR(128) NOT NULL,
  `rid` VARCHAR(128) NULL,
  `cat` VARCHAR(128) NULL,
  `n` VARCHAR(255) NULL,
  `pr` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `a` TINYINT(1) NOT NULL DEFAULT 1,
  `o` INT NOT NULL DEFAULT 0,
  `data` LONGTEXT NULL,
  `updated_at` VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_menu_items_rid` (`rid`),
  KEY `idx_menu_items_cat` (`cat`),
  KEY `idx_menu_items_active` (`a`),
  KEY `idx_menu_items_order` (`o`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `orders` (
  `id` VARCHAR(128) NOT NULL,
  `rid` VARCHAR(128) NULL,
  `seq` INT NOT NULL DEFAULT 0,
  `order_number` VARCHAR(64) NULL,
  `cn` VARCHAR(255) NULL,
  `cp` VARCHAR(64) NULL,
  `tot` DECIMAL(14,2) NOT NULL DEFAULT 0,
  `st` VARCHAR(64) NULL,
  `at` BIGINT NULL,
  `data` LONGTEXT NULL,
  `updated_at` VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_orders_rid` (`rid`),
  KEY `idx_orders_at` (`at`),
  KEY `idx_orders_st` (`st`),
  KEY `idx_orders_cp` (`cp`),
  KEY `idx_orders_rid_at` (`rid`, `at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `telegram_links` (
  `id` VARCHAR(128) NOT NULL,
  `normalized_phone` VARCHAR(64) NULL,
  `phone` VARCHAR(64) NULL,
  `chat_id` VARCHAR(64) NULL,
  `username` VARCHAR(128) NULL,
  `first_name` VARCHAR(255) NULL,
  `linked_at` BIGINT NULL,
  `data` LONGTEXT NULL,
  `updated_at` VARCHAR(64) NULL,
  PRIMARY KEY (`id`),
  KEY `idx_tg_links_phone` (`normalized_phone`),
  KEY `idx_tg_links_chat` (`chat_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `change_logs` (
  `id` VARCHAR(128) NOT NULL,
  `action` VARCHAR(255) NULL,
  `entity_type` VARCHAR(64) NULL,
  `entity_id` VARCHAR(128) NULL,
  `actor` VARCHAR(255) NULL,
  `details` TEXT NULL,
  `ip` VARCHAR(64) NULL,
  `type` VARCHAR(64) NULL,
  `at` BIGINT NULL,
  `data` LONGTEXT NULL,
  PRIMARY KEY (`id`),
  KEY `idx_change_logs_at` (`at`),
  KEY `idx_change_logs_entity` (`entity_type`),
  KEY `idx_change_logs_type` (`type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Supplementary key-value table for settings, notes, reports, loyalty, finance,
-- sessions, OTP tokens, and push subscriptions (binary media/fonts stored on disk).
CREATE TABLE IF NOT EXISTS `app_kv` (
  `k` VARCHAR(255) NOT NULL,
  `v` LONGTEXT NULL,
  `updated_at` BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (`k`),
  KEY `idx_app_kv_updated` (`updated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
