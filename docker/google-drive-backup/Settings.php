<?php

declare(strict_types=1);

namespace GoogleDriveBackup;

/**
 * Files in the data folder, because the worker runs without webtrees.
 */
final class Settings
{
    private const string FOLDER = __DIR__ . '/../../data/google-drive-backup/';

    /**
     * @return array{client_id:string,client_secret:string,refresh_token:string,key:string,requested:int}
     */
    public static function load(): array
    {
        return self::read('settings.json') + ['client_id' => '', 'client_secret' => '', 'refresh_token' => '', 'key' => '', 'requested' => 0];
    }

    /**
     * @param array<string,int|string> $changes
     *
     * @return array<string,int|string>
     */
    public static function save(array $changes): array
    {
        $settings = $changes + self::load();
        self::write('settings.json', $settings);

        return $settings;
    }

    /**
     * @return array{alive:int,attempt:int,success:int,error:string,files:int,bytes:int}
     */
    public static function status(): array
    {
        return self::read('status.json') + ['alive' => 0, 'attempt' => 0, 'success' => 0, 'error' => '', 'files' => 0, 'bytes' => 0];
    }

    /**
     * @param array<string,int|string> $changes
     */
    public static function saveStatus(array $changes): void
    {
        self::write('status.json', $changes + self::status());
    }

    /**
     * @return array<string,mixed>
     */
    private static function read(string $file): array
    {
        $path = self::FOLDER . $file;

        // An unreadable file must not look like an empty one, because saving would replace the key
        return is_file($path) ? json_decode((string) file_get_contents($path), true, 9, JSON_THROW_ON_ERROR) : [];
    }

    /**
     * @param array<string,int|string> $data
     */
    private static function write(string $file, array $data): void
    {
        if (!is_dir(self::FOLDER)) {
            mkdir(self::FOLDER, 0700);
        }

        // Readers see the old or the new file, never a part of it
        $temporary = tempnam(self::FOLDER, 'tmp');

        if ($temporary === false || file_put_contents($temporary, json_encode($data, JSON_THROW_ON_ERROR)) === false || !rename($temporary, self::FOLDER . $file)) {
            throw new \RuntimeException('Cannot write ' . $file);
        }
    }
}
