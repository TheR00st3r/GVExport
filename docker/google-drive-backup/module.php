<?php

/**
 * Connects the backup service with Google Drive. worker.php copies the backups.
 */

declare(strict_types=1);

namespace GoogleDriveBackup;

use Fisharebest\Webtrees\FlashMessages;
use Fisharebest\Webtrees\Http\Exceptions\HttpBadRequestException;
use Fisharebest\Webtrees\Http\RequestHandlers\ModuleAction;
use Fisharebest\Webtrees\I18N;
use Fisharebest\Webtrees\Module\AbstractModule;
use Fisharebest\Webtrees\Module\ModuleConfigInterface;
use Fisharebest\Webtrees\Module\ModuleConfigTrait;
use Fisharebest\Webtrees\Module\ModuleCustomInterface;
use Fisharebest\Webtrees\Module\ModuleCustomTrait;
use Fisharebest\Webtrees\Registry;
use Fisharebest\Webtrees\Session;
use Fisharebest\Webtrees\Validator;
use Fisharebest\Webtrees\View;
use Psr\Http\Client\ClientExceptionInterface;
use Psr\Http\Client\ClientInterface;
use Psr\Http\Message\RequestFactoryInterface;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;
use Psr\Http\Message\StreamFactoryInterface;

require_once __DIR__ . '/Settings.php';

// Only administrators can use actions with "Admin" in the name
return new class () extends AbstractModule implements ModuleCustomInterface, ModuleConfigInterface {
    use ModuleCustomTrait;
    use ModuleConfigTrait;

    private const string AUTH_URL  = 'https://accounts.google.com/o/oauth2/v2/auth';
    private const string TOKEN_URL = 'https://oauth2.googleapis.com/token';

    // Only the files that were created with this access
    private const string SCOPE = 'https://www.googleapis.com/auth/drive.file';

    public function title(): string
    {
        return I18N::translate('Backup to Google Drive');
    }

    public function description(): string
    {
        return I18N::translate('Copies the backups to Google Drive every night, encrypted.');
    }

    public function customModuleAuthorName(): string
    {
        return 'TheR00st3r';
    }

    public function customModuleVersion(): string
    {
        return '1.0.0';
    }

    public function resourcesFolder(): string
    {
        return __DIR__ . '/resources/';
    }

    /**
     * @return array<string,string>
     */
    public function customTranslations(string $language): array
    {
        return $language === 'de' ? require __DIR__ . '/resources/de.php' : [];
    }

    public function boot(): void
    {
        View::registerNamespace($this->name(), $this->resourcesFolder() . 'views/');
    }

    public function getAdminAction(ServerRequestInterface $request): ResponseInterface
    {
        $this->layout = 'layouts/administration';
        $settings     = Settings::load();

        // The key exists before the first upload, so that it can be saved in time
        if ($settings['key'] === '') {
            $settings = Settings::save(['key' => base64_encode(random_bytes(30))]);
        }

        return $this->viewResponse($this->name() . '::admin', [
            'title'        => $this->title(),
            'tree'         => null,
            'settings'     => $settings,
            'status'       => Settings::status(),
            'redirect_url' => $this->actionUrl('AdminCallback'),
            'connect_url'  => $this->actionUrl('AdminConnect'),
            'upload_url'   => $this->actionUrl('AdminUpload'),
            'remove_url'   => $this->actionUrl('AdminDisconnect'),
        ]);
    }

    public function postAdminConnectAction(ServerRequestInterface $request): ResponseInterface
    {
        $id     = trim(Validator::parsedBody($request)->string('client_id'));
        $secret = trim(Validator::parsedBody($request)->string('client_secret'));

        // The page does not show the secret again. Empty means unchanged.
        if ($secret === '') {
            $secret = Settings::load()['client_secret'];
        }

        if (!str_ends_with($id, '.apps.googleusercontent.com') || $secret === '') {
            FlashMessages::addMessage(I18N::translate('The client ID ends with “.apps.googleusercontent.com”. Copy the client ID and the client secret from Google.'), 'danger');

            return redirect($this->getConfigLink());
        }

        Settings::save(['client_id' => $id, 'client_secret' => $secret]);

        $state    = bin2hex(random_bytes(16));
        $verifier = bin2hex(random_bytes(32));
        Session::put('google-drive-backup', [$state, $verifier]);

        return redirect(self::AUTH_URL . '?' . http_build_query([
            'client_id'             => $id,
            'redirect_uri'          => $this->actionUrl('AdminCallback'),
            'response_type'         => 'code',
            'scope'                 => self::SCOPE,
            'state'                 => $state,
            'code_challenge'        => rtrim(strtr(base64_encode(hash('sha256', $verifier, true)), '+/', '-_'), '='),
            'code_challenge_method' => 'S256',
            // Google only sends a refresh token with these two
            'access_type'           => 'offline',
            'prompt'                => 'consent',
        ]));
    }

    /**
     * Google sends the user back to this page.
     */
    public function getAdminCallbackAction(ServerRequestInterface $request): ResponseInterface
    {
        [$state, $verifier] = Session::pull('google-drive-backup') ?? ['', ''];

        if ($state === '' || !hash_equals($state, Validator::queryParams($request)->string('state', ''))) {
            throw new HttpBadRequestException(I18N::translate('This form has expired. Try again.'));
        }

        $error = Validator::queryParams($request)->string('error', '');
        $token = [];

        if ($error === '') {
            $settings = Settings::load();
            $token    = $this->requestToken([
                'client_id'     => $settings['client_id'],
                'client_secret' => $settings['client_secret'],
                'code'          => Validator::queryParams($request)->string('code', ''),
                'code_verifier' => $verifier,
                'grant_type'    => 'authorization_code',
                'redirect_uri'  => $this->actionUrl('AdminCallback'),
            ]);
            $error = (string) ($token['error_description'] ?? $token['error'] ?? '');
        }

        // Users can remove the permission on Google's page and still continue
        if ($error === '' && !in_array(self::SCOPE, explode(' ', (string) ($token['scope'] ?? '')), true)) {
            $error = I18N::translate('The permission for Google Drive is missing. Tick it on the page of Google.');
        }

        if ($error === '' && ($token['refresh_token'] ?? '') === '') {
            $error = I18N::translate('The answer from Google was not complete.');
        }

        if ($error !== '') {
            FlashMessages::addMessage(I18N::translate('Could not connect to Google Drive: %s', e($error)), 'danger');
        } else {
            Settings::save(['refresh_token' => $token['refresh_token'], 'requested' => time()]);
            FlashMessages::addMessage(I18N::translate('Google Drive is connected. The first upload starts within a minute.'), 'success');
        }

        return redirect($this->getConfigLink());
    }

    public function postAdminUploadAction(): ResponseInterface
    {
        Settings::save(['requested' => time()]);
        FlashMessages::addMessage(I18N::translate('The upload starts within a minute.'), 'success');

        return redirect($this->getConfigLink());
    }

    public function postAdminDisconnectAction(): ResponseInterface
    {
        // Keep the key. The files on Google Drive can only be read with it.
        Settings::save(['refresh_token' => '']);
        FlashMessages::addMessage(I18N::translate('Google Drive is disconnected. The files on Google Drive were not deleted.'), 'success');

        return redirect($this->getConfigLink());
    }

    private function actionUrl(string $action): string
    {
        return route(ModuleAction::class, ['module' => $this->name(), 'action' => $action]);
    }

    /**
     * @param array<string,string> $parameters
     *
     * @return array<string,mixed>
     */
    private function requestToken(array $parameters): array
    {
        $request = Registry::container()->get(RequestFactoryInterface::class)
            ->createRequest('POST', self::TOKEN_URL)
            ->withHeader('content-type', 'application/x-www-form-urlencoded')
            ->withBody(Registry::container()->get(StreamFactoryInterface::class)->createStream(http_build_query($parameters)));

        try {
            $response = Registry::container()->get(ClientInterface::class)->sendRequest($request);
        } catch (ClientExceptionInterface) {
            return ['error' => I18N::translate('Google cannot be reached.')];
        }

        $token = json_decode((string) $response->getBody(), true);

        return is_array($token) ? $token : ['error' => 'HTTP ' . $response->getStatusCode()];
    }
};
