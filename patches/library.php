<?php
/**
 * Disc patch catalog for the PlayStation patcher.
 *
 * An optional projects directory beside the repository root supplies local
 * test patches without copying manifests into the dashboard. The catalog is
 * empty when that directory is absent. Only patch metadata and declared
 * replacement files are served; retail images are never exposed.
 */

declare(strict_types=1);

const PATCH_PROJECT_ROOT = __DIR__ . '/../../projects';

$action = isset($_GET['action']) ? (string) $_GET['action'] : 'catalog';
if ($action === 'catalog') {
    patchCatalogRespond();
    exit;
}
if ($action === 'file') {
    patchFileRespond();
    exit;
}
patchRespond(400, ['ok' => false, 'error' => 'Unknown action.']);

function patchRespond(int $status, array $payload): void
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    echo json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE) . "\n";
}

function patchFileUrl(string $id, string $path): string
{
    return 'library.php?action=file&id=' . rawurlencode($id) . '&path=' . rawurlencode($path);
}

/**
 * @return array<int, array<string, mixed>>
 */
function patchCatalogEntries(): array
{
    $root = realpath(PATCH_PROJECT_ROOT);
    if ($root === false) {
        throw new RuntimeException('The projects folder was not found.');
    }

    $manifestPaths = glob($root . '/*/patches/*/patches.txt') ?: [];
    $entries = [];
    foreach ($manifestPaths as $manifestPath) {
        $patchDir = dirname($manifestPath);
        $patchName = basename($patchDir);
        if (strpos($patchName, '_') === 0) {
            continue;
        }
        $game = basename(dirname(dirname($patchDir)));
        $id = $game . '/' . $patchName;

        $metadata = null;
        $jsonPath = $patchDir . '/patch.json';
        if (is_file($jsonPath)) {
            $decoded = json_decode((string) file_get_contents($jsonPath), true);
            if (is_array($decoded)) {
                $metadata = $decoded;
            }
        }

        $files = [];
        if (is_array($metadata['files'] ?? null)) {
            foreach ($metadata['files'] as $file) {
                if (!is_array($file) || !isset($file['source'])) {
                    continue;
                }
                $copy = $file;
                $copy['url'] = patchFileUrl($id, (string) $file['source']);
                $files[] = $copy;
            }
        }

        $entries[] = [
            'id' => $id,
            'game' => $game,
            'dir' => $patchName,
            'name' => is_array($metadata) && isset($metadata['name'])
                ? (string) $metadata['name'] : $patchName,
            'volume' => is_array($metadata) && isset($metadata['volume'])
                ? (string) $metadata['volume'] : '',
            'discs' => is_array($metadata) && isset($metadata['discs'])
                ? $metadata['discs'] : [],
            'order' => is_array($metadata) && isset($metadata['order'])
                ? $metadata['order'] : 0,
            'requiresReboot' => !is_array($metadata) || !isset($metadata['requiresReboot'])
                || $metadata['requiresReboot'] !== false,
            'hasMetadata' => is_array($metadata),
            'patchJson' => $metadata,
            'files' => $files,
            'patchesUrl' => patchFileUrl($id, 'patches.txt'),
            'patchUrl' => is_file($jsonPath) ? patchFileUrl($id, 'patch.json') : null,
            'readmeUrl' => is_file($patchDir . '/README.md')
                ? patchFileUrl($id, 'README.md') : null,
        ];
    }

    usort($entries, static function (array $a, array $b): int {
        return strcmp((string) $a['game'], (string) $b['game'])
            ?: ((int) $a['order'] <=> (int) $b['order'])
            ?: strcmp((string) $a['name'], (string) $b['name']);
    });
    return $entries;
}

function patchCatalogRespond(): void
{
    if (realpath(PATCH_PROJECT_ROOT) === false) {
        patchRespond(200, ['ok' => true, 'available' => false, 'patches' => []]);
        return;
    }
    try {
        patchRespond(200, ['ok' => true, 'available' => true, 'patches' => patchCatalogEntries()]);
    } catch (Throwable $error) {
        error_log('patches/library.php: ' . $error->getMessage());
        patchRespond(500, ['ok' => false, 'error' => 'Could not read the patch catalog.']);
    }
}

function patchFileRespond(): void
{
    $id = isset($_GET['id']) ? (string) $_GET['id'] : '';
    $path = isset($_GET['path']) ? (string) $_GET['path'] : '';
    if (!preg_match('#^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$#', $id)) {
        patchRespond(400, ['ok' => false, 'error' => 'Invalid patch id.']);
        return;
    }
    if ($path === '' || strpos(str_replace('\\', '/', $path), '..') !== false) {
        patchRespond(400, ['ok' => false, 'error' => 'Invalid patch path.']);
        return;
    }

    [$game, $patchName] = explode('/', $id, 2);
    $projectRoot = realpath(PATCH_PROJECT_ROOT);
    if ($projectRoot === false) {
        patchRespond(404, ['ok' => false, 'error' => 'The patch catalog is not available.']);
        return;
    }
    $base = realpath($projectRoot . '/' . $game . '/patches/' . $patchName);
    if ($base === false || !is_dir($base)) {
        patchRespond(404, ['ok' => false, 'error' => 'Patch not found.']);
        return;
    }

    $relative = ltrim(str_replace('\\', '/', $path), '/');
    $full = realpath($base . '/' . $relative);
    if ($full === false || !is_file($full)) {
        patchRespond(404, ['ok' => false, 'error' => 'File not found.']);
        return;
    }
    $prefix = $base . DIRECTORY_SEPARATOR;
    if (strpos($full, $prefix) !== 0) {
        patchRespond(403, ['ok' => false, 'error' => 'Path escapes the patch folder.']);
        return;
    }

    $inner = substr($full, strlen($prefix));
    $allowed = in_array($inner, ['patches.txt', 'patch.json', 'README.md'], true)
        || strpos($inner, 'files/') === 0;
    if (!$allowed) {
        patchRespond(403, ['ok' => false, 'error' => 'That file is not part of the patch contract.']);
        return;
    }

    $size = filesize($full);
    if ($size === false) {
        patchRespond(500, ['ok' => false, 'error' => 'Could not stat the file.']);
        return;
    }
    $offset = isset($_GET['offset']) ? max(0, (int) $_GET['offset']) : 0;
    $length = isset($_GET['length']) ? max(0, (int) $_GET['length']) : $size - $offset;
    if ($offset > $size) {
        patchRespond(416, ['ok' => false, 'error' => 'Offset is outside the file.']);
        return;
    }
    $length = min($length, $size - $offset);

    header('Content-Type: application/octet-stream');
    header('Content-Length: ' . $length);
    header('Accept-Ranges: bytes');
    header('Cache-Control: no-store');
    if (isset($_GET['offset']) || isset($_GET['length'])) {
        header('Content-Range: bytes ' . $offset . '-' . ($offset + $length - 1) . '/' . $size);
    }
    $handle = fopen($full, 'rb');
    if ($handle === false) {
        patchRespond(500, ['ok' => false, 'error' => 'Could not open the file.']);
        return;
    }
    if ($offset > 0) {
        fseek($handle, $offset);
    }
    echo stream_get_contents($handle, $length);
    fclose($handle);
}
