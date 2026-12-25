<?php

/**
 * Copies the files in /backup to Google Drive. Runs in its own container, next to webtrees:
 *   php modules_v4/google-drive-backup/worker.php
 */

declare(strict_types=1);

use GoogleDriveBackup\Settings;

if (PHP_SAPI !== 'cli') {
    exit;
}

require __DIR__ . '/Settings.php';

// PHP ignores the time zone of the container
date_default_timezone_set(getenv('TZ') ?: 'UTC');

/**
 * @param array<string,string> $environment
 * @param list<string>         $arguments
 */
function rclone(array $environment, array $arguments, string $input = ''): string
{
    // No configuration file, so secrets are neither saved twice nor visible in the list of processes
    $environment += ['RCLONE_CONFIG' => '', 'RCLONE_LOG_LEVEL' => 'ERROR', 'PATH' => (string) getenv('PATH'), 'HOME' => '/tmp', 'TZ' => (string) getenv('TZ')];
    $errors       = tmpfile();
    $process      = proc_open(['rclone', ...$arguments], [['pipe', 'r'], ['pipe', 'w'], $errors], $pipes, null, $environment);
    fwrite($pipes[0], $input);
    fclose($pipes[0]);
    $output = (string) stream_get_contents($pipes[1]);

    if (proc_close($process) !== 0) {
        rewind($errors);
        throw new RuntimeException(trim((string) stream_get_contents($errors)));
    }

    return trim($output);
}

/**
 * @param array<string,int|string> $settings
 *
 * @return array{count:int,bytes:int}
 */
function upload(array $settings): array
{
    // Without new backups, deleting the old ones would leave nothing after 30 days
    $new = array_filter(glob('/backup/webtrees-*-data.tar.gz') ?: [], static fn (string $file): bool => filemtime($file) > time() - 90000);

    if ($new === []) {
        throw new RuntimeException('No backup of the last 25 hours in /backup');
    }

    $environment = [
        'RCLONE_CONFIG_GDRIVE_TYPE'          => 'drive',
        'RCLONE_CONFIG_GDRIVE_SCOPE'         => 'drive.file',
        'RCLONE_CONFIG_GDRIVE_CLIENT_ID'     => $settings['client_id'],
        'RCLONE_CONFIG_GDRIVE_CLIENT_SECRET' => $settings['client_secret'],
        'RCLONE_CONFIG_GDRIVE_TOKEN'         => json_encode(['access_token' => '-', 'token_type' => 'Bearer', 'refresh_token' => $settings['refresh_token'], 'expiry' => '2000-01-01T00:00:00Z']),
        'RCLONE_CONFIG_CRYPT_TYPE'           => 'crypt',
        'RCLONE_CONFIG_CRYPT_REMOTE'         => 'gdrive:webtrees-backup',
        'RCLONE_CONFIG_CRYPT_PASSWORD'       => rclone([], ['obscure', '-'], $settings['key']),
    ];

    $files = ['--include', 'webtrees-*.gz'];

    // Not "sync", so damage on the server does not delete anything on Google Drive
    rclone($environment, ['copy', '/backup', 'crypt:', ...$files, '--max-age', '14d']);
    rclone($environment, ['cryptcheck', '/backup', 'crypt:', ...$files, '--max-age', '14d', '--one-way']);
    rclone($environment, ['delete', 'crypt:', ...$files, '--min-age', '30d']);

    return json_decode(rclone($environment, ['size', 'crypt:', '--json']), true, 9, JSON_THROW_ON_ERROR);
}

while (true) {
    $settings = Settings::load();
    $status   = Settings::status();

    // Every day at 3:30, after the backup at 3:00, or when requested on the page. After an error, try again each hour.
    $due       = strtotime('today 03:30') <= time() ? strtotime('today 03:30') : strtotime('yesterday 03:30');
    $requested = (int) $settings['requested'];

    if ($settings['refresh_token'] !== '' && $status['success'] < max($due, $requested) && ($status['attempt'] < $requested || $status['attempt'] < time() - 3600)) {
        $start = time();
        Settings::saveStatus(['alive' => $start, 'attempt' => $start]);

        try {
            $size = upload($settings);
            Settings::saveStatus(['success' => $start, 'error' => '', 'files' => $size['count'], 'bytes' => $size['bytes']]);
            echo 'Uploaded: ', $size['count'], " files\n";
        } catch (Throwable $exception) {
            Settings::saveStatus(['error' => mb_strcut($exception->getMessage(), -1000)]);
            fwrite(STDERR, 'Upload failed: ' . $exception->getMessage() . "\n");
        }
    }

    Settings::saveStatus(['alive' => time()]);

    if (($argv[1] ?? '') === 'once') {
        break;
    }

    sleep(60);
}
