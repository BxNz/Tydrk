CREATE TABLE IF NOT EXISTS tournaments (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tournament_state_meta (
    tournament_id INT UNSIGNED NOT NULL PRIMARY KEY,
    team_count SMALLINT UNSIGNED NOT NULL,
    group_count SMALLINT UNSIGNED NOT NULL,
    court_count SMALLINT UNSIGNED NOT NULL DEFAULT 2,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_tournament_state_meta_tournament FOREIGN KEY (tournament_id)
        REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tournament_state_teams (
    tournament_id INT UNSIGNED NOT NULL,
    group_no SMALLINT UNSIGNED NOT NULL,
    team_no SMALLINT UNSIGNED NOT NULL,
    name VARCHAR(120) NOT NULL,
    PRIMARY KEY (tournament_id, group_no, team_no),
    CONSTRAINT fk_tournament_state_teams_tournament FOREIGN KEY (tournament_id)
        REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tournament_state_results (
    tournament_id INT UNSIGNED NOT NULL,
    stage VARCHAR(12) NOT NULL,
    match_key VARCHAR(32) NOT NULL,
    score_a SMALLINT UNSIGNED NULL,
    score_b SMALLINT UNSIGNED NULL,
    PRIMARY KEY (tournament_id, stage, match_key),
    CONSTRAINT fk_tournament_state_results_tournament FOREIGN KEY (tournament_id)
        REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tournament_admins (
    id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(32) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role VARCHAR(16) NOT NULL DEFAULT 'admin',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tournament_manager_assignments (
    manager_id INT UNSIGNED NOT NULL,
    tournament_id INT UNSIGNED NOT NULL,
    PRIMARY KEY (manager_id, tournament_id),
    CONSTRAINT fk_tournament_manager_account FOREIGN KEY (manager_id)
        REFERENCES tournament_admins (id) ON DELETE CASCADE,
    CONSTRAINT fk_tournament_manager_tournament FOREIGN KEY (tournament_id)
        REFERENCES tournaments (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
