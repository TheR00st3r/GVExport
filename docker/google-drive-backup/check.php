<?php

/**
 * Sends an email to the administrators if there is no new backup in /backup, or if it is not on Google Drive.
 * Run this once a day, after the backup:
 *   php modules_v4/google-drive-backup/check.php
 */

declare(strict_types=1);

use Fisharebest\Webtrees\Cli\Console;
use Fisharebest\Webtrees\Contracts\UserInterface;
use Fisharebest\Webtrees\Registry;
use Fisharebest\Webtrees\Services\EmailService;
use Fisharebest\Webtrees\Services\UserService;
use Fisharebest\Webtrees\SiteUser;
use Fisharebest\Webtrees\Webtrees;
use GoogleDriveBackup\Settings;

if (PHP_SAPI !== 'cli') {
    exit;
}

chdir(__DIR__ . '/../..');
require 'vendor/autoload.php';
require __DIR__ . '/Settings.php';

$problems = [];
$status   = Settings::status();
// Without the folder, nobody would notice that the backups are missing.
$times    = array_map(filemtime(...), glob('/backup/webtrees-*.sql.gz') ?: []);
$limit    = time() - 26 * 3600;

if ($times === [] || max($times) < $limit) {
    $problems[] = 'There is no backup of the last 26 hours.';
}

if (Settings::load()['refresh_token'] !== '' && $status['success'] < $limit) {
    $problems[] = 'The last upload to Google Drive failed.';
}

if ($problems === []) {
    echo "Backup is OK\n";
    exit;
}

Webtrees::new()->bootstrap();
(new Console())->bootstrap();

$german = require __DIR__ . '/resources/de.php';
$failed = false;

foreach (Registry::container()->get(UserService::class)->administrators() as $user) {
    $translate = static fn (string $text): string => str_starts_with($user->getPreference(UserInterface::PREF_LANGUAGE), 'de') ? $german[$text] : $text;
    $text      = implode("\n", array_map($translate, [...$problems, 'You find the details in the log of the containers and in the control panel, under modules.']));
    $sent      = Registry::container()->get(EmailService::class)->send(new SiteUser(), $user, new SiteUser(), $translate('Problem with the backup of webtrees'), $text, nl2br(e($text)));
    $failed    = $failed || !$sent;
}

echo implode("\n", $problems), $failed ? "\nThe email could not be sent\n" : "\nEmail sent\n";
exit(1);
