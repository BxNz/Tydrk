<?php
declare(strict_types=1);

function respond(array $body, int $status = 200): void
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);
    exit;
}

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store, private');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');
ini_set('display_errors', '0');

if (!is_file(__DIR__ . '/config.php')) {
    respond(['error' => 'Server setup is incomplete: config.php is missing.'], 503);
}

define('APP_BOOTSTRAPPED', true);
require_once __DIR__ . '/config.php';

if (!defined('DB_HOST') || !defined('DB_NAME') || !defined('DB_USER') || !defined('DB_PASS') || !defined('APP_SETUP_KEY')) {
    respond(['error' => 'Server setup is incomplete: database configuration is missing.'], 503);
}

$https = (!empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off') ||
    (isset($_SERVER['HTTP_X_FORWARDED_PROTO']) && strtolower((string)$_SERVER['HTTP_X_FORWARDED_PROTO']) === 'https');
ini_set('session.use_strict_mode', '1');
ini_set('session.use_only_cookies', '1');
session_set_cookie_params([
    'lifetime' => 0,
    'path' => '/',
    'secure' => $https,
    'httponly' => true,
    'samesite' => 'Strict',
]);
session_start();
if (!isset($_SESSION['csrf_token'])) {
    $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
}

function database(): PDO
{
    static $connection = null;
    if ($connection instanceof PDO) {
        return $connection;
    }

    $dsn = 'mysql:host=' . DB_HOST . ';dbname=' . DB_NAME . ';charset=utf8mb4';
    $connection = new PDO($dsn, DB_USER, DB_PASS, [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
    ]);

    $connection->exec(
        'CREATE TABLE IF NOT EXISTS tournaments (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            name VARCHAR(120) NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
    );
    $connection->exec(
        'CREATE TABLE IF NOT EXISTS tournament_state_meta (
            tournament_id INT UNSIGNED NOT NULL PRIMARY KEY,
            team_count SMALLINT UNSIGNED NOT NULL,
            group_count SMALLINT UNSIGNED NOT NULL,
            court_count SMALLINT UNSIGNED NOT NULL DEFAULT 2,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            CONSTRAINT fk_tournament_state_meta_tournament FOREIGN KEY (tournament_id)
                REFERENCES tournaments (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
    );
    if (!columnExists($connection, 'tournament_state_meta', 'court_count')) {
        $connection->exec(
            'ALTER TABLE tournament_state_meta ADD COLUMN court_count SMALLINT UNSIGNED NOT NULL DEFAULT 2 AFTER group_count'
        );
    }
    $connection->exec(
        'CREATE TABLE IF NOT EXISTS tournament_state_teams (
            tournament_id INT UNSIGNED NOT NULL,
            group_no SMALLINT UNSIGNED NOT NULL,
            team_no SMALLINT UNSIGNED NOT NULL,
            name VARCHAR(120) NOT NULL,
            PRIMARY KEY (tournament_id, group_no, team_no),
            CONSTRAINT fk_tournament_state_teams_tournament FOREIGN KEY (tournament_id)
                REFERENCES tournaments (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
    );
    $connection->exec(
        'CREATE TABLE IF NOT EXISTS tournament_state_results (
            tournament_id INT UNSIGNED NOT NULL,
            stage VARCHAR(12) NOT NULL,
            match_key VARCHAR(32) NOT NULL,
            score_a SMALLINT UNSIGNED NULL,
            score_b SMALLINT UNSIGNED NULL,
            PRIMARY KEY (tournament_id, stage, match_key),
            CONSTRAINT fk_tournament_state_results_tournament FOREIGN KEY (tournament_id)
                REFERENCES tournaments (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
    );
    $connection->exec(
        'CREATE TABLE IF NOT EXISTS tournament_admins (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            username VARCHAR(32) NOT NULL UNIQUE,
            password_hash VARCHAR(255) NOT NULL,
            role VARCHAR(16) NOT NULL DEFAULT \'admin\',
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
    );
    if (!columnExists($connection, 'tournament_admins', 'role')) {
        $connection->exec(
            'ALTER TABLE tournament_admins ADD COLUMN role VARCHAR(16) NOT NULL DEFAULT \'admin\' AFTER password_hash'
        );
    }
    $connection->exec(
        'CREATE TABLE IF NOT EXISTS tournament_manager_assignments (
            manager_id INT UNSIGNED NOT NULL,
            tournament_id INT UNSIGNED NOT NULL,
            PRIMARY KEY (manager_id, tournament_id),
            CONSTRAINT fk_tournament_manager_account FOREIGN KEY (manager_id)
                REFERENCES tournament_admins (id) ON DELETE CASCADE,
            CONSTRAINT fk_tournament_manager_tournament FOREIGN KEY (tournament_id)
                REFERENCES tournaments (id) ON DELETE CASCADE
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci'
    );

    ensureInitialTournament($connection);

    return $connection;
}

function columnExists(PDO $pdo, string $table, string $column): bool
{
    $query = $pdo->prepare(
        'SELECT COUNT(*) FROM information_schema.columns
         WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?'
    );
    $query->execute([$table, $column]);
    return (int)$query->fetchColumn() > 0;
}

function tableExists(PDO $pdo, string $table): bool
{
    $query = $pdo->prepare(
        'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?'
    );
    $query->execute([$table]);
    return (int)$query->fetchColumn() > 0;
}

function readLegacyTournamentState(PDO $pdo): ?array
{
    foreach (['tournament_meta', 'tournament_teams', 'tournament_results'] as $table) {
        if (!tableExists($pdo, $table)) {
            return null;
        }
    }

    $meta = $pdo->query('SELECT team_count, group_count FROM tournament_meta WHERE id = 1')->fetch();
    if (!$meta) {
        return null;
    }

    $groupCount = (int)$meta['group_count'];
    $teams = array_fill(0, $groupCount, []);
    foreach ($pdo->query('SELECT group_no, team_no, name FROM tournament_teams ORDER BY group_no, team_no') as $team) {
        $groupIndex = (int)$team['group_no'];
        if ($groupIndex >= 0 && $groupIndex < $groupCount) {
            $teams[$groupIndex][] = (string)$team['name'];
        }
    }

    $results = [];
    $ko = [];
    foreach ($pdo->query('SELECT stage, match_key, score_a, score_b FROM tournament_results') as $result) {
        $score = [
            'a' => $result['score_a'] === null ? null : (int)$result['score_a'],
            'b' => $result['score_b'] === null ? null : (int)$result['score_b'],
        ];
        if ($result['stage'] === 'group') {
            $results[$result['match_key']] = $score;
        } else {
            $ko[$result['match_key']] = $score;
        }
    }

    return ['teams' => $teams, 'results' => $results, 'ko' => $ko];
}

function ensureInitialTournament(PDO $pdo): void
{
    if ((int)$pdo->query('SELECT COUNT(*) FROM tournaments')->fetchColumn() > 0) {
        return;
    }

    $state = readLegacyTournamentState($pdo);
    if ($state !== null) {
        $state = validateTournamentState($state);
    }
    $pdo->beginTransaction();
    try {
        $insert = $pdo->prepare('INSERT INTO tournaments (name) VALUES (?)');
        $insert->execute(['Tournament 1']);
        if ($state !== null) {
            persistTournamentState($pdo, (int)$pdo->lastInsertId(), $state);
        }
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }
}

function csrfValid(): bool
{
    $provided = $_SERVER['HTTP_X_CSRF_TOKEN'] ?? '';
    return is_string($provided) && isset($_SESSION['csrf_token']) &&
        hash_equals((string)$_SESSION['csrf_token'], $provided);
}

function requireCsrf(): void
{
    if (!csrfValid()) {
        respond(['error' => 'Request expired. Reload the page and try again.'], 403);
    }
}

function requestBody(): array
{
    $raw = file_get_contents('php://input');
    $body = json_decode($raw === false ? '' : $raw, true);
    if (!is_array($body)) {
        respond(['error' => 'Invalid JSON request.'], 400);
    }
    return $body;
}

function currentAdmin(PDO $pdo): ?array
{
    $adminId = $_SESSION['admin_id'] ?? null;
    if (!is_int($adminId) && !ctype_digit((string)$adminId)) {
        return null;
    }
    $query = $pdo->prepare('SELECT id, username, role FROM tournament_admins WHERE id = ?');
    $query->execute([(int)$adminId]);
    $admin = $query->fetch();
    return $admin ?: null;
}

function requireAdmin(PDO $pdo): array
{
    $admin = currentAdmin($pdo);
    if ($admin === null) {
        respond(['error' => 'Login is required.'], 401);
    }
    if ($admin['role'] !== 'admin') {
        respond(['error' => 'Admin permission is required.'], 403);
    }
    return $admin;
}

function requireSignedIn(PDO $pdo): array
{
    $account = currentAdmin($pdo);
    if ($account === null) {
        respond(['error' => 'Login is required.'], 401);
    }
    return $account;
}

function canManageTournament(PDO $pdo, array $account, int $tournamentId): bool
{
    if ($account['role'] === 'admin') {
        return true;
    }
    $query = $pdo->prepare(
        'SELECT COUNT(*) FROM tournament_manager_assignments WHERE manager_id = ? AND tournament_id = ?'
    );
    $query->execute([(int)$account['id'], $tournamentId]);
    return (int)$query->fetchColumn() > 0;
}

function tournamentIdFrom($value): int
{
    if ((!is_int($value) && !is_string($value)) || !ctype_digit((string)$value) || (int)$value < 1) {
        respond(['error' => 'A valid tournament must be selected.'], 400);
    }
    return (int)$value;
}

function requireTournament(PDO $pdo, int $tournamentId): array
{
    $query = $pdo->prepare('SELECT id, name FROM tournaments WHERE id = ?');
    $query->execute([$tournamentId]);
    $tournament = $query->fetch();
    if (!$tournament) {
        respond(['error' => 'Tournament not found.'], 404);
    }
    return $tournament;
}

function defaultTournamentState(): array
{
    return [
        'courtCount' => 2,
        'teams' => [
            ['ທີມ A1', 'ທີມ A2', 'ທີມ A3', 'ທີມ A4', 'ທີມ A5'],
            ['ທີມ B1', 'ທີມ B2', 'ທີມ B3', 'ທີມ B4', 'ທີມ B5'],
        ],
        'results' => new stdClass(),
        'ko' => new stdClass(),
    ];
}

function readTournamentState(PDO $pdo, int $tournamentId): array
{
    $metaQuery = $pdo->prepare(
        'SELECT team_count, group_count, court_count FROM tournament_state_meta WHERE tournament_id = ?'
    );
    $metaQuery->execute([$tournamentId]);
    $meta = $metaQuery->fetch();
    if (!$meta) {
        return ['configured' => false, 'state' => defaultTournamentState()];
    }

    $groupCount = (int)$meta['group_count'];
    $teams = array_fill(0, $groupCount, []);
    $teamQuery = $pdo->prepare(
        'SELECT group_no, team_no, name FROM tournament_state_teams WHERE tournament_id = ? ORDER BY group_no, team_no'
    );
    $teamQuery->execute([$tournamentId]);
    foreach ($teamQuery as $team) {
        $groupIndex = (int)$team['group_no'];
        if ($groupIndex >= 0 && $groupIndex < $groupCount) {
            $teams[$groupIndex][] = (string)$team['name'];
        }
    }

    $results = [];
    $ko = [];
    $resultQuery = $pdo->prepare(
        'SELECT stage, match_key, score_a, score_b FROM tournament_state_results
         WHERE tournament_id = ? ORDER BY stage, match_key'
    );
    $resultQuery->execute([$tournamentId]);
    foreach ($resultQuery as $result) {
        $score = [
            'a' => $result['score_a'] === null ? null : (int)$result['score_a'],
            'b' => $result['score_b'] === null ? null : (int)$result['score_b'],
        ];
        if ($result['stage'] === 'group') {
            $results[$result['match_key']] = $score;
        } else {
            $ko[$result['match_key']] = $score;
        }
    }

    return [
        'configured' => true,
        'state' => [
            'courtCount' => (int)$meta['court_count'],
            'teams' => $teams,
            'results' => (object)$results,
            'ko' => (object)$ko,
        ],
    ];
}

function isListArray(array $value): bool
{
    return array_values($value) === $value;
}

function validateManagerTournamentIds(PDO $pdo, $value): array
{
    if (!is_array($value) || !isListArray($value) || count($value) < 1 || count($value) > 100) {
        respond(['error' => 'Assign the manager to at least one tournament.'], 400);
    }

    $tournamentIds = [];
    foreach ($value as $item) {
        $tournamentId = tournamentIdFrom($item);
        if (in_array($tournamentId, $tournamentIds, true)) {
            respond(['error' => 'A tournament cannot be assigned more than once.'], 400);
        }
        requireTournament($pdo, $tournamentId);
        $tournamentIds[] = $tournamentId;
    }
    return $tournamentIds;
}

function replaceManagerAssignments(PDO $pdo, int $managerId, array $tournamentIds): void
{
    $delete = $pdo->prepare('DELETE FROM tournament_manager_assignments WHERE manager_id = ?');
    $delete->execute([$managerId]);
    $insert = $pdo->prepare(
        'INSERT INTO tournament_manager_assignments (manager_id, tournament_id) VALUES (?, ?)'
    );
    foreach ($tournamentIds as $tournamentId) {
        $insert->execute([$managerId, $tournamentId]);
    }
}

function readTournamentManagers(PDO $pdo): array
{
    $managers = $pdo->query(
        "SELECT id, username FROM tournament_admins WHERE role = 'manager' ORDER BY username"
    )->fetchAll();
    $assignments = $pdo->prepare(
        'SELECT tournament_id FROM tournament_manager_assignments WHERE manager_id = ? ORDER BY tournament_id'
    );
    foreach ($managers as &$manager) {
        $manager['id'] = (int)$manager['id'];
        $assignments->execute([$manager['id']]);
        $manager['tournamentIds'] = array_map('intval', $assignments->fetchAll(PDO::FETCH_COLUMN));
    }
    unset($manager);
    return $managers;
}

function readScore(array $score, string $side, int $maximum): ?int
{
    $value = $score[$side] ?? null;
    if ($value === null) {
        return null;
    }
    if (!is_int($value) || $value < 0 || $value > $maximum) {
        respond(['error' => 'Scores must be whole numbers within the allowed range.'], 400);
    }
    return $value;
}

function validateTournamentState(array $state): array
{
    $courtCount = $state['courtCount'] ?? 2;
    $teams = $state['teams'] ?? null;
    $results = $state['results'] ?? null;
    $ko = $state['ko'] ?? [];
    if (!is_array($teams) || !isListArray($teams) ||
        (!is_array($results) && !($results instanceof stdClass)) ||
        (!is_array($ko) && !($ko instanceof stdClass))) {
        respond(['error' => 'Tournament data has an invalid shape.'], 400);
    }
    if (!is_int($courtCount) || $courtCount < 1 || $courtCount > 20) {
        respond(['error' => 'Choose between 1 and 20 courts.'], 400);
    }
    if ($results instanceof stdClass) {
        $results = (array)$results;
    }
    if ($ko instanceof stdClass) {
        $ko = (array)$ko;
    }

    $teamCount = 0;
    foreach ($teams as $group) {
        if (!is_array($group) || !isListArray($group) || count($group) < 2) {
            respond(['error' => 'Each group must contain at least two teams.'], 400);
        }
        foreach ($group as $name) {
            if (!is_string($name) || trim($name) === '' || preg_match('/\A.{1,120}\z/us', $name) !== 1) {
                respond(['error' => 'Team names must be 1–120 characters.'], 400);
            }
        }
        $teamCount += count($group);
    }

    $groupCount = count($teams);
    $validGroupCounts = [1, 2, 4, 8, 16];
    if ($teamCount < 4 || $teamCount > 32 || !in_array($groupCount, $validGroupCounts, true) ||
        $teamCount % $groupCount !== 0 || $teamCount / $groupCount < 2) {
        respond(['error' => 'Choose 4–32 teams and an evenly dividing group count of 1, 2, 4, 8, or 16.'], 400);
    }
    $teamsPerGroup = $teamCount / $groupCount;
    foreach ($teams as $group) {
        if (count($group) !== $teamsPerGroup) {
            respond(['error' => 'All groups must contain the same number of teams.'], 400);
        }
    }

    $groupMatchCount = intdiv($teamsPerGroup * ($teamsPerGroup - 1), 2);
    $validatedResults = [];
    foreach ($results as $key => $score) {
        if (!is_string($key) || !preg_match('/^g([0-9]+)m([0-9]+)$/', $key, $parts) ||
            (int)$parts[1] >= $groupCount || (int)$parts[2] >= $groupMatchCount || !is_array($score)) {
            respond(['error' => 'A group match result is invalid.'], 400);
        }
        $validatedResults[$key] = [
            'a' => readScore($score, 'a', 999),
            'b' => readScore($score, 'b', 999),
        ];
    }

    $roundCount = (int)round(log($groupCount * 2, 2));
    $validatedKo = [];
    foreach ($ko as $key => $score) {
        if (!is_string($key) || !is_array($score)) {
            respond(['error' => 'A knockout result is invalid.'], 400);
        }
        if ($key === 'third') {
            if ($groupCount < 2) {
                respond(['error' => 'A third-place match is not available in this format.'], 400);
            }
        } elseif (preg_match('/^k([0-9]+)m([0-9]+)$/', $key, $parts)) {
            $round = (int)$parts[1];
            $match = (int)$parts[2];
            if ($round >= $roundCount || $match >= intdiv($groupCount, 2 ** $round)) {
                respond(['error' => 'A knockout match result is outside this bracket.'], 400);
            }
        } else {
            respond(['error' => 'A knockout match result is invalid.'], 400);
        }
        $validatedKo[$key] = [
            'a' => readScore($score, 'a', 2),
            'b' => readScore($score, 'b', 2),
        ];
    }

    return [
        'courtCount' => $courtCount,
        'teams' => $teams,
        'results' => $validatedResults,
        'ko' => $validatedKo,
    ];
}

function persistTournamentState(PDO $pdo, int $tournamentId, array $state): void
{
    $teamCount = array_sum(array_map('count', $state['teams']));
    $groupCount = count($state['teams']);
    $meta = $pdo->prepare(
        'INSERT INTO tournament_state_meta (tournament_id, team_count, group_count, court_count) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE team_count = VALUES(team_count), group_count = VALUES(group_count),
            court_count = VALUES(court_count)'
    );
    $meta->execute([$tournamentId, $teamCount, $groupCount, $state['courtCount']]);
    $deleteTeams = $pdo->prepare('DELETE FROM tournament_state_teams WHERE tournament_id = ?');
    $deleteTeams->execute([$tournamentId]);
    $deleteResults = $pdo->prepare('DELETE FROM tournament_state_results WHERE tournament_id = ?');
    $deleteResults->execute([$tournamentId]);

    $teamInsert = $pdo->prepare(
        'INSERT INTO tournament_state_teams (tournament_id, group_no, team_no, name) VALUES (?, ?, ?, ?)'
    );
    foreach ($state['teams'] as $groupIndex => $group) {
        foreach ($group as $teamIndex => $name) {
            $teamInsert->execute([$tournamentId, $groupIndex, $teamIndex, trim($name)]);
        }
    }

    $resultInsert = $pdo->prepare(
        'INSERT INTO tournament_state_results (tournament_id, stage, match_key, score_a, score_b) VALUES (?, ?, ?, ?, ?)'
    );
    foreach ($state['results'] as $key => $score) {
        $resultInsert->execute([$tournamentId, 'group', $key, $score['a'], $score['b']]);
    }
    foreach ($state['ko'] as $key => $score) {
        $resultInsert->execute([$tournamentId, 'knockout', $key, $score['a'], $score['b']]);
    }
}

function storeTournamentState(PDO $pdo, int $tournamentId, array $state): void
{
    $state = validateTournamentState($state);
    $pdo->beginTransaction();
    try {
        persistTournamentState($pdo, $tournamentId, $state);
        $pdo->commit();
    } catch (Throwable $error) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $error;
    }
}

try {
    $pdo = database();
    $action = $_GET['action'] ?? '';
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

    if ($action === 'auth' && $method === 'GET') {
        $admin = currentAdmin($pdo);
        $count = (int)$pdo->query('SELECT COUNT(*) FROM tournament_admins')->fetchColumn();
        respond([
            'isAdmin' => $admin !== null && $admin['role'] === 'admin',
            'role' => $admin['role'] ?? null,
            'username' => $admin['username'] ?? null,
            'needsSetup' => $count === 0,
            'csrfToken' => $_SESSION['csrf_token'],
        ]);
    }

    if ($action === 'tournaments' && $method === 'GET') {
        $account = currentAdmin($pdo);
        if ($account !== null && $account['role'] === 'admin') {
            $tournaments = $pdo->query(
                'SELECT id, name, 1 AS canManage FROM tournaments ORDER BY id'
            )->fetchAll();
        } elseif ($account !== null && $account['role'] === 'manager') {
            $query = $pdo->prepare(
                'SELECT t.id, t.name, CASE WHEN a.manager_id IS NULL THEN 0 ELSE 1 END AS canManage
                 FROM tournaments t
                 LEFT JOIN tournament_manager_assignments a
                    ON a.tournament_id = t.id AND a.manager_id = ?
                 ORDER BY t.id'
            );
            $query->execute([(int)$account['id']]);
            $tournaments = $query->fetchAll();
        } else {
            $tournaments = $pdo->query(
                'SELECT id, name, 0 AS canManage FROM tournaments ORDER BY id'
            )->fetchAll();
        }
        foreach ($tournaments as &$tournament) {
            $tournament['id'] = (int)$tournament['id'];
            $tournament['canManage'] = (bool)$tournament['canManage'];
        }
        unset($tournament);
        respond(['tournaments' => $tournaments]);
    }

    if ($action === 'state' && $method === 'GET') {
        $tournamentId = tournamentIdFrom($_GET['tournamentId'] ?? null);
        requireTournament($pdo, $tournamentId);
        $state = readTournamentState($pdo, $tournamentId);
        $account = currentAdmin($pdo);
        $state['canManage'] = $account !== null && canManageTournament($pdo, $account, $tournamentId);
        respond($state);
    }

    if ($action === 'managers' && $method === 'GET') {
        requireAdmin($pdo);
        respond(['managers' => readTournamentManagers($pdo)]);
    }

    if ($method !== 'POST') {
        respond(['error' => 'Method not allowed.'], 405);
    }

    requireCsrf();
    $body = requestBody();

    if ($action === 'managers') {
        requireAdmin($pdo);
        $tournamentIds = validateManagerTournamentIds($pdo, $body['tournamentIds'] ?? null);
        $managerIdValue = $body['managerId'] ?? null;

        if ($managerIdValue !== null) {
            $managerId = tournamentIdFrom($managerIdValue);
            $managerQuery = $pdo->prepare(
                "SELECT id FROM tournament_admins WHERE id = ? AND role = 'manager'"
            );
            $managerQuery->execute([$managerId]);
            if (!$managerQuery->fetch()) {
                respond(['error' => 'Tournament manager not found.'], 404);
            }
            $pdo->beginTransaction();
            try {
                replaceManagerAssignments($pdo, $managerId, $tournamentIds);
                $pdo->commit();
            } catch (Throwable $error) {
                if ($pdo->inTransaction()) {
                    $pdo->rollBack();
                }
                throw $error;
            }
            respond(['updated' => true]);
        }

        $username = trim((string)($body['username'] ?? ''));
        $password = (string)($body['password'] ?? '');
        $confirmPassword = (string)($body['confirmPassword'] ?? '');
        if (!preg_match('/\A[a-zA-Z0-9_.-]{3,32}\z/', $username)) {
            respond(['error' => 'Username must be 3–32 letters, numbers, dots, underscores, or hyphens.'], 400);
        }
        if (strlen($password) < 12 || strlen($password) > 200 || $password !== $confirmPassword) {
            respond(['error' => 'Use matching passwords that are 12–200 characters long.'], 400);
        }
        $existing = $pdo->prepare('SELECT COUNT(*) FROM tournament_admins WHERE username = ?');
        $existing->execute([$username]);
        if ((int)$existing->fetchColumn() > 0) {
            respond(['error' => 'That username is already in use.'], 409);
        }

        $pdo->beginTransaction();
        try {
            $insert = $pdo->prepare(
                "INSERT INTO tournament_admins (username, password_hash, role) VALUES (?, ?, 'manager')"
            );
            $insert->execute([$username, password_hash($password, PASSWORD_DEFAULT)]);
            $managerId = (int)$pdo->lastInsertId();
            replaceManagerAssignments($pdo, $managerId, $tournamentIds);
            $pdo->commit();
        } catch (Throwable $error) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $error;
        }
        respond(['manager' => ['id' => $managerId, 'username' => $username, 'tournamentIds' => $tournamentIds]]);
    }

    if ($action === 'tournaments') {
        requireAdmin($pdo);
        $name = trim((string)($body['name'] ?? ''));
        if (preg_match('/\A.{1,120}\z/us', $name) !== 1) {
            respond(['error' => 'Tournament name must be 1–120 characters.'], 400);
        }

        $initialState = validateTournamentState(defaultTournamentState());
        $pdo->beginTransaction();
        try {
            $insert = $pdo->prepare('INSERT INTO tournaments (name) VALUES (?)');
            $insert->execute([$name]);
            $tournamentId = (int)$pdo->lastInsertId();
            persistTournamentState($pdo, $tournamentId, $initialState);
            $pdo->commit();
        } catch (Throwable $error) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $error;
        }
        respond(['tournament' => ['id' => $tournamentId, 'name' => $name]]);
    }

    if ($action === 'setup') {
        if ((int)$pdo->query('SELECT COUNT(*) FROM tournament_admins')->fetchColumn() !== 0) {
            respond(['error' => 'Admin setup has already been completed.'], 409);
        }
        $setupKey = (string)($body['setupKey'] ?? '');
        if (APP_SETUP_KEY === '' || strlen(APP_SETUP_KEY) < 32 || !hash_equals(APP_SETUP_KEY, $setupKey)) {
            respond(['error' => 'Setup key is missing or incorrect. Check APP_SETUP_KEY in config.php.'], 403);
        }
        $username = trim((string)($body['username'] ?? ''));
        $password = (string)($body['password'] ?? '');
        $confirmPassword = (string)($body['confirmPassword'] ?? '');
        if (!preg_match('/\A[a-zA-Z0-9_.-]{3,32}\z/', $username)) {
            respond(['error' => 'Username must be 3–32 letters, numbers, dots, underscores, or hyphens.'], 400);
        }
        if (strlen($password) < 12 || strlen($password) > 200 || $password !== $confirmPassword) {
            respond(['error' => 'Use matching passwords that are 12–200 characters long.'], 400);
        }
        $insert = $pdo->prepare(
            "INSERT INTO tournament_admins (username, password_hash, role) VALUES (?, ?, 'admin')"
        );
        $insert->execute([$username, password_hash($password, PASSWORD_DEFAULT)]);
        session_regenerate_id(true);
        $_SESSION['admin_id'] = (int)$pdo->lastInsertId();
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
        respond([
            'isAdmin' => true,
            'role' => 'admin',
            'username' => $username,
            'csrfToken' => $_SESSION['csrf_token'],
        ]);
    }

    if ($action === 'login') {
        $username = trim((string)($body['username'] ?? ''));
        $password = (string)($body['password'] ?? '');
        $query = $pdo->prepare('SELECT id, username, password_hash, role FROM tournament_admins WHERE username = ?');
        $query->execute([$username]);
        $admin = $query->fetch();
        if (!$admin || !password_verify($password, $admin['password_hash'])) {
            respond(['error' => 'Username or password is incorrect.'], 401);
        }
        session_regenerate_id(true);
        $_SESSION['admin_id'] = (int)$admin['id'];
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
        respond([
            'isAdmin' => $admin['role'] === 'admin',
            'role' => $admin['role'],
            'username' => $admin['username'],
            'csrfToken' => $_SESSION['csrf_token'],
        ]);
    }

    if ($action === 'logout') {
        requireSignedIn($pdo);
        unset($_SESSION['admin_id']);
        $_SESSION['csrf_token'] = bin2hex(random_bytes(32));
        respond(['isAdmin' => false, 'csrfToken' => $_SESSION['csrf_token']]);
    }

    if ($action === 'state') {
        $account = requireSignedIn($pdo);
        $tournamentId = tournamentIdFrom($body['tournamentId'] ?? null);
        requireTournament($pdo, $tournamentId);
        if (!canManageTournament($pdo, $account, $tournamentId)) {
            respond(['error' => 'You are not assigned to manage this tournament.'], 403);
        }
        unset($body['tournamentId']);
        storeTournamentState($pdo, $tournamentId, $body);
        respond(['saved' => true]);
    }

    respond(['error' => 'Unknown action.'], 404);
} catch (Throwable $error) {
    error_log('Badminton tournament API error: ' . $error->getMessage());
    respond(['error' => 'Server or database error. Check the hosting database settings and server error log.'], 500);
}
