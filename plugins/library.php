<?php
/**
 * Per-game plugin catalog.
 *
 * Plugins live beside this file as
 *   plugins/<systemId>/<gameId>/<pluginId>/
 * with a game.json at the game level and a plugin.json in each plugin folder.
 * The dashboard is served from the repository root, so the browser can read
 * the manifest and open the plugin entry page without copying it elsewhere.
 */

declare(strict_types=1);

const PLUGIN_ROOT = __DIR__;

$action = isset($_GET['action']) ? (string) $_GET['action'] : 'catalog';
if ($action === 'catalog') {
    pluginCatalogRespond();
    exit;
}
pluginRespond(400, ['ok' => false, 'error' => 'Unknown action.']);

function pluginRespond(int $status, array $payload): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
}

function pluginReadJson(string $path): ?array
{
    if (!is_file($path)) {
        return null;
    }
    $decoded = json_decode((string) file_get_contents($path), true);
    return is_array($decoded) ? $decoded : null;
}

/**
 * Match one game.json against the running disc. The volume label is stable
 * across both Wild Arms 2 discs; the ROM name is the fallback when a raw image
 * has no usable volume label.
 */
function pluginGameMatches(array $game, string $volume, string $romName): bool
{
    foreach ((array) ($game['volumes'] ?? []) as $candidate) {
        if ($volume !== '' && strcasecmp((string) $candidate, $volume) === 0) {
            return true;
        }
    }
    foreach ((array) ($game['names'] ?? []) as $candidate) {
        if ($romName !== '' && stripos($romName, (string) $candidate) !== false) {
            return true;
        }
    }
    return false;
}

function pluginSafeEntry(string $entry): bool
{
    if ($entry === '' || strpos($entry, '..') !== false) {
        return false;
    }
    return (bool) preg_match('#^[A-Za-z0-9._/-]+$#', $entry);
}

/**
 * @return array<int, array<string, mixed>>
 */
function pluginCatalogEntries(string $systemId, string $volume, string $romName): array
{
    $systemRoot = PLUGIN_ROOT . '/' . $systemId;
    if (!is_dir($systemRoot)) {
        return [];
    }

    $entries = [];
    foreach (glob($systemRoot . '/*/game.json') ?: [] as $gameJson) {
        $gameDir = dirname($gameJson);
        $game = pluginReadJson($gameJson);
        if ($game === null || !pluginGameMatches($game, $volume, $romName)) {
            continue;
        }
        $gameId = basename($gameDir);
        $gameName = (string) ($game['name'] ?? $gameId);

        foreach (glob($gameDir . '/*/plugin.json') ?: [] as $pluginJson) {
            $pluginDir = dirname($pluginJson);
            $plugin = pluginReadJson($pluginJson);
            if ($plugin === null) {
                continue;
            }
            $pluginId = basename($pluginDir);
            $entry = (string) ($plugin['entry'] ?? 'index.html');
            if (!pluginSafeEntry($entry)) {
                continue;
            }
            $entries[] = [
                'id' => $gameId . '/' . $pluginId,
                'systemId' => $systemId,
                'gameId' => $gameId,
                'gameName' => $gameName,
                'pluginId' => $pluginId,
                'name' => (string) ($plugin['name'] ?? $pluginId),
                'description' => (string) ($plugin['description'] ?? ''),
                'kind' => (string) ($plugin['kind'] ?? ''),
                'order' => (int) ($plugin['order'] ?? 0),
                'entry' => $entry,
                'entryPath' => 'plugins/' . $systemId . '/' . $gameId . '/' . $pluginId . '/' . $entry,
            ];
        }
    }

    usort($entries, static function (array $a, array $b): int {
        return strcmp((string) $a['gameName'], (string) $b['gameName'])
            ?: ((int) $a['order'] <=> (int) $b['order'])
            ?: strcmp((string) $a['name'], (string) $b['name']);
    });
    return $entries;
}

function pluginCatalogRespond(): void
{
    $systemId = isset($_GET['systemId']) ? (string) $_GET['systemId'] : '';
    if (!preg_match('#^[A-Za-z0-9_-]+$#', $systemId)) {
        pluginRespond(400, ['ok' => false, 'error' => 'Invalid system id.']);
        return;
    }

    try {
        pluginRespond(200, [
            'ok' => true,
            'plugins' => pluginCatalogEntries(
                $systemId,
                isset($_GET['volume']) ? (string) $_GET['volume'] : '',
                isset($_GET['rom']) ? (string) $_GET['rom'] : ''
            ),
        ]);
    } catch (Throwable $error) {
        error_log('plugins/library.php: ' . $error->getMessage());
        pluginRespond(500, ['ok' => false, 'error' => 'Could not read the plugin catalog.']);
    }
}
