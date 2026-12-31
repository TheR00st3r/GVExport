<?php

/**
 * GraphViz module for Webtrees
 *
 * Ported to Webtrees by Iain MacDonald <ijmacd@gmail.com>
 */
// Classes and libraries for module system
//
// webtrees: Web based Family History software
// Copyright (C) 2012 webtrees development team.
//
// Derived from PhpGedView
// Copyright (C) 2010 John Finlay
//
// This program is free software; you can redistribute it and/or modify
// it under the terms of the GNU General Public License as published by
// the Free Software Foundation; either version 2 of the License, or
// (at your option) any later version.
//
// This program is distributed in the hope that it will be useful,
// but WITHOUT ANY WARRANTY; without even the implied warranty of
// MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
// GNU General Public License for more details.
//
// You should have received a copy of the GNU General Public License
// along with this program; if not, write to the Free Software
// Foundation, Inc., 59 Temple Place, Suite 330, Boston, MA  02111-1307  USA

namespace vendor\WebtreesModules\gvexport;

require_once dirname(__FILE__) . "/config.php";

// Auto-load class files
spl_autoload_register(function ($class) {
    if (strpos($class, "\gvexport\\")) {
        $name = basename(dirname(__FILE__) . "/app/" . str_replace('\\', '/', $class . '.php'));
        include dirname(__FILE__) . "/app/" . $name;
    }
});

use Exception;
use Fisharebest\Webtrees\Auth;
use Fisharebest\Webtrees\Contracts\UserInterface;
use Fisharebest\Webtrees\DB;
use Fisharebest\Webtrees\Registry;
use Fisharebest\Webtrees\I18N;
use Fisharebest\Localization\Translation;
use Fisharebest\Webtrees\Individual;
use Fisharebest\Webtrees\Module\AbstractModule;
use Fisharebest\Webtrees\Module\ModuleCustomInterface;
use Fisharebest\Webtrees\Module\ModuleChartInterface;
use Fisharebest\Webtrees\Module\ModuleCustomTrait;
use Fisharebest\Webtrees\Module\ModuleChartTrait;
use Fisharebest\Webtrees\Module\ModuleConfigInterface;
use Fisharebest\Webtrees\Module\ModuleConfigTrait;
use Fisharebest\Webtrees\FlashMessages;
use Fisharebest\Webtrees\Http\RequestHandlers\ModuleAction;
use Fisharebest\Webtrees\Menu;
use Fisharebest\Webtrees\Services\ModuleService;
use Fisharebest\Webtrees\Validator;
use Fisharebest\Webtrees\View;
use Fisharebest\Webtrees\Tree;
use Fisharebest\Webtrees\Webtrees;
use JsonException;
use Psr\Http\Message\ResponseInterface;
use Psr\Http\Message\ServerRequestInterface;


/**
 * Main class for GVExport module
 */
class GVExport extends AbstractModule implements ModuleCustomInterface, ModuleChartInterface, ModuleConfigInterface
{

    use ModuleCustomTrait;
    use ModuleChartTrait;
    use ModuleConfigTrait;
    public const CUSTOM_VERSION     = '2.2.7';
    public const CUSTOM_MODULE      = "GVExport";
    public const CUSTOM_DESCRIPTION = "Generate a diagram of everyone in your family tree. Highly customisable, with the ability to navigate in your browser or export the diagram to a file.";
    public const CUSTOM_LATEST      = 'https://raw.githubusercontent.com/Neriderc/' . self::CUSTOM_MODULE . '/main/latest-version.txt';
    public const SUPPORT_URL        = 'https://github.com/Neriderc/GVExport';
    public string $base_url;
    public ModuleService $module_service;

    /**
     *
     * @param ModuleService $module_service
     */
    public function __construct(ModuleService $module_service)
    {
        $this->module_service = $module_service;
    }

    public function boot(): void
    {
        // Register a namespace for our views.
        View::registerNamespace($this->name(), $this->resourcesFolder() . 'views/');
    }

    public function resourcesFolder(): string
    {
        return __DIR__ . '/resources/';
    }

    public function title(): string
    {
        return 'GVExport';
    }

    public function description(): string
    {
        return I18N::translate(self::CUSTOM_DESCRIPTION);
    }

    public function chartMenuClass(): string
    {
        return 'menu-chart-familybook';
    }

    public function chartBoxMenu(Individual $individual): ?Menu
    {
        return $this->chartMenu($individual);
    }

    public function chartUrl(Individual $individual, array $parameters = []): string
    {
        return route(ModuleAction::class, array_merge($parameters, [
            'module' => $this->name(),
            'action' => 'Chart',
            'xref' => $individual->xref(),
            'tree' => $individual->tree()->name(),
        ]));
    }

    /**
     * The version of this module.
     *
     * @return string
     */
    public function customModuleVersion(): string
    {
        return self::CUSTOM_VERSION;
    }

    /**
     * A URL that will provide the latest version of this module.
     *
     * @return string
     */
    public function customModuleLatestVersionUrl(): string
    {
        return self::CUSTOM_LATEST;
    }

    /**
     * Where to get support for this module.
     *
     * @return string
     */
    public function customModuleSupportUrl(): string
    {
        return self::SUPPORT_URL;
    }

    public function getIndividual(Tree $tree, String $xref): Individual
    {
        $individual = Registry::individualFactory()->make($xref, $tree);
        return Auth::checkIndividualAccess($individual, false, true);
    }

    /**
     * @throws Exception
     */
    public function getChartAction(ServerRequestInterface $request): ResponseInterface
    {
        $tree = Validator::attributes($request)->tree();
        Auth::checkComponentAccess($this, ModuleChartInterface::class, $tree, Auth::user());

        if (isset($request->getQueryParams()['xref'])) {
            $xref = $request->getQueryParams()['xref'];
        } else {
            $xref = $tree->getUserPreference(Auth::user(), UserInterface::PREF_TREE_ACCOUNT_XREF);
        }
        $individual = $this->getIndividual($tree, $tree->significantIndividual(Auth::user(), $xref)->xref());
        $userDefaultVars = (new Settings($tree))->getAdminSettings($this);
        $settings = new Settings($tree);
        $userDefaultVars['first_render'] = true;
        if (isset($_REQUEST['reset'])) {
            if (!$userDefaultVars['enable_graphviz'] && $userDefaultVars['graphviz_bin'] != "") {
                $userDefaultVars['graphviz_bin'] = "";
            }
            $userDefaultVars['first_render'] = false; // Allow settings to be overwritten by defaults
        } else if (isset($_REQUEST['t'])) {
            try {
                if (ctype_alnum($_REQUEST['t'])) {
                    $this->base_url = $this->strip_param_from_url($this->chartUrl($individual), 'xref');
                    $tokenSettings = $settings->loadSettingsToken($this, $tree, $_REQUEST['t']);
                    foreach ($tokenSettings as $key => $value) {
                        $userDefaultVars[$key] = $value;
                    }
                } else {
                    throw new Exception("Invalid token");
                }
            } catch (Exception $e) {
                $userDefaultVars = $settings->loadUserSettings($this, $tree);
            }
        } else {
            // Load settings from webtrees
            $userDefaultVars = $settings->loadUserSettings($this, $tree);
        }
        $otypes = $this->getOTypes($userDefaultVars);

        if (!isset($userDefaultVars['first_render'])) {
            $userDefaultVars['first_render'] = true;
        }

        return $this->viewResponse($this->name() . '::page', [
            'tree'          => $tree,
            'individual'    => $individual,
            'title'         => 'GVExport',
            'vars'          => $userDefaultVars,
            'otypes'        => $otypes,
            'cartempty'     => !ClippingsCart::hasIndividualsOrFamilies($tree),
            'module'        => $this
        ]);
    }

    /**
     * Where are the Javascript functions for this module stored?
     *
     * @return ResponseInterface
     *
     * @throws JsonException
     */
    public function getJSAction(): ResponseInterface
    {
        return response(
            file_get_contents($this->resourcesFolder() . 'javascript' . DIRECTORY_SEPARATOR . 'gvexport.js'),
            self::httpStatusCode(200),
            ['content-type' => 'text/javascript']
        );
    }

    public function postChartAction(ServerRequestInterface $request): ResponseInterface
    {
        $tree = Validator::attributes($request)->tree();
        if (isset($_POST['json_data'])) {
            $individual = $this->getIndividual($tree, $tree->significantIndividual(Auth::user(), '')->xref());
            $this->base_url = $this->strip_param_from_url($this->chartUrl($individual), 'xref');
            $api = new ApiHandler($request, $this, $tree);
            return $api->handle();
        } else {
            $vars_data = Validator::parsedBody($request)->array('vars');
            try {
                // The browser view is answered without a file, because all guests share one temporary
                // directory, and requests at the same time could receive each other's diagram
                if (isset($_POST["browser"]) && $_POST["browser"] == "true") {
                    return response(
                        $this->createGraphVizDump($tree, $vars_data, $this->createTempDir()),
                        self::httpStatusCode(200),
                        ['content-type' => 'text/plain; charset=utf-8']
                    );
                }
                $temp_dir = $this->saveDOTFile($tree, $vars_data);
            } catch (Exception $e) {
                \Fisharebest\Webtrees\Log::addErrorLog('GVExport: failed to generate file: ' . $e);
                return Registry::responseFactory()->response(I18N::translate('The diagram could not be created. The website logs contain the details.'), self::httpStatusCode(406));
            }

            $outputFile = new OutputFile($temp_dir, $vars_data["output_type"], $this);
            return $outputFile->downloadFile();
        }
    }

    /**
     * @param ServerRequestInterface $request
     * @return ResponseInterface
     */
    public function getAdminAction(ServerRequestInterface $request): ResponseInterface
    {
        $this->layout = 'layouts/administration';
        $otypes = $this->getOTypes((new Settings())->getAdminSettings($this));
        $response['module'] = $this;
        $response['otypes'] = $otypes;
        if (isset($_REQUEST['reset']) && $_REQUEST['reset'] === "1") {
            $response['vars'] = (new Settings())->getDefaultSettings();
        } else {
            $response['vars'] = (new Settings())->getAdminSettings($this);
        }

        $response['title'] = $this->title();

        return $this->viewResponse($this->name() . '::' . 'settings', $response);
    }

    /**
     * save the user preferences in the database
     *
     * @param ServerRequestInterface $request
     * @return ResponseInterface
     */
    public function postAdminAction(ServerRequestInterface $request): ResponseInterface
    {
        $params = (array) $request->getParsedBody();
        $formSubmission = new FormSubmission($request->getAttribute('tree'));
        $vars_data = Validator::parsedBody($request)->array('vars');
        $vars = $formSubmission->load($vars_data, $this);
        if ($params['save'] === '1') {
            (new Settings())->saveAdminSettings($this, $vars);
            FlashMessages::addMessage(I18N::translate(
                'The preferences for the module “%s” have been updated.',
                $this->title()
            ), 'success');
        }
        return redirect($this->getConfigLink());
    }

    /**
     * @return string The user's temporary directory, created if needed
     */
    private function createTempDir(): string
    {
        $temp_dir = (new File())->sys_get_temp_dir_my() . "/" . md5((string) Auth::id());
        if (!is_dir($temp_dir)) {
            mkdir($temp_dir);
        }
        return $temp_dir;
    }

    /**
     * Creates and saves a DOT file
     *
     * @param array<mixed> $vars_data
     * @return    string    Directory where the file is saved
     * @throws Exception
     */
    function saveDOTFile(Tree $tree, array $vars_data): string
    {
        $temp_dir = $this->createTempDir();

        // Create the dump
        $contents = $this->createGraphVizDump($tree, $vars_data, $temp_dir);

        // Put the contents into the file
        $settings = (new Settings())->getAdminSettings($this);
        $fid = fopen($temp_dir . "/" . $settings['filename'] . ".dot", "w");
        fwrite($fid, $contents);
        fclose($fid);

        return $temp_dir;
    }

    /**
     *     
     * @param array<mixed> $vars_data
     * @throws Exception
     */
    function createGraphVizDump(Tree $tree, array $vars_data, String $temp_dir): string
    {
        $out = "";

        $settings = new Settings();
        $dot = $this->createDot($tree, $vars_data, $settings, $temp_dir);



        // Get out DOT file
        if (isset($_POST["browser"]) && $_POST["browser"] == "true" && $this->isRepeatable($dot->settings)) {
            $out .= $this->createDotDumpOnce($dot, $tree);
        } else {
            $out .= $dot->createDOTDump();
        }
        // Not earlier, as the saved row stays locked until the end of the request, and other requests wait for it
        $settings->saveUserSettings($this, $tree, $dot->settings);
        if (isset($_POST["browser"]) && $_POST["browser"] == "true") {
            $dot->messages[] = I18N::translate('Generated diagram with %s individuals, %s family records, and %s images', (string) sizeof($dot->individuals), (string) sizeof($dot->families), (string) substr_count($out, '<IMG'));
            $response['messages'] = $dot->messages;
            $response['enable_debug_mode'] = $dot->debug_string;
            $response['dot'] = $out;
            $response['structure'] = $dot->structure;
            try {
                $response['settings'] = $settings->getSettingsJson($this, $tree, Settings::ID_MAIN_SETTINGS);
            } catch (Exception $e) {
                $dot->messages[] = 'Failed to retrieve settings JSON';
            }
            $r = json_encode($response);
        } else {
            $r = $out;
        }
        // Only downloads need this. Changing the session here would undo changes made to it by requests at the same
        // time, such as adding to the clippings cart
        if (!isset($_POST["browser"]) || $_POST["browser"] != "true") {
            Diagram::updateRecordCount($dot->settings['time_token'], sizeof($dot->individuals), sizeof($dot->families), substr_count($out, '<IMG'));
        }
        return $r;
    }

    /**
     * @param array<mixed> $settings
     * @return bool Whether the same settings always lead to the same diagram
     */
    private function isRepeatable(array $settings): bool
    {
        return !$settings['enable_debug_mode']
            && (int) $settings['arrow_colour_type'] !== Settings::OPTION_ARROW_RANDOM_COLOUR
            && (int) $settings['arrow_style'] !== 50; // Random
    }

    /**
     * Large diagrams take seconds, and most of the time the same one is opened again. So keep the last one of each user
     * until the settings or something in the tree changes.
     */
    private function createDotDumpOnce(Dot $dot, Tree $tree): string
    {
        $settings = $dot->settings;
        $starts = $settings['xref_list'];
        unset($settings['xref_list'], $settings['time_token'], $settings['temp_dir'], $settings['updated_date']);
        $state = [$settings, ClippingsCart::getXrefsInCart($tree), I18N::languageTag(), date('Y-m-d'), Webtrees::VERSION, filemtime(__DIR__ . '/app/Dot.php'), route(ModuleAction::class, ['module' => $this->name(), 'action' => 'Chart', 'tree' => $tree->name()])];
        // webtrees 2.3 replaced the database library used by earlier versions with its own
        $new = method_exists(DB::class, 'query');
        $rows = fn (string $table, string $column, $value) => $new
            ? DB::query($table)->whereEqual($column, $value)
            : DB::table($table)->where($column, '=', $value);
        // Changes are recorded, but not an import, so also count the records
        foreach (['change' => 'gedcom_id', 'individuals' => 'i_file', 'families' => 'f_file', 'media' => 'm_file', 'link' => 'l_file'] as $table => $column) {
            $state[] = $rows($table, $column, $tree->id())->count();
        }
        $state[] = ($new ? $rows('change', 'gedcom_id', $tree->id())->whereEqual('status', 'pending') : $rows('change', 'gedcom_id', $tree->id())->where('status', '=', 'pending'))->count();
        // Who may see what
        foreach (['gedcom_setting', 'default_resn', 'user_gedcom_setting'] as $table) {
            $state[] = json_encode($rows($table, 'gedcom_id', $tree->id())->select('*')->get());
        }
        $state[] = json_encode($rows('user_setting', 'user_id', Auth::id() ?? 0)->whereIn('setting_name', [UserInterface::PREF_IS_ADMINISTRATOR, UserInterface::PREF_TIME_ZONE])->select('*')->get());
        $state = md5(serialize($state));
        $hash = $state . md5($starts);

        $cache = Registry::cache()->file();
        $key = $this->name() . '-diagram-' . $tree->id() . '-' . Auth::id();
        $create = function () use ($dot, $hash): array {
            $out = $dot->createDOTDump();
            return ['hash' => $hash, 'data' => gzcompress(serialize([$out, $dot->individuals, $dot->families, $dot->messages, $dot->structure, $dot->known]), 1)];
        };
        $read = fn (array $diagram): array => unserialize(gzuncompress($diagram['data']), ['allowed_classes' => false]);
        $diagram = $cache->remember($key, $create);
        if ($diagram['hash'] !== $hash) {
            // Only other starting individuals: the tiles stay the same
            if (str_starts_with($diagram['hash'], $state)) {
                $dot->known = $read($diagram)[5];
            }
            // Not the one from the cache: guests share it, so another guest may have saved a different diagram by now
            $diagram = $create();
            $cache->forget($key);
            $cache->remember($key, fn (): array => $diagram);
        }
        [$out, $dot->individuals, $dot->families, $dot->messages, $dot->structure] = $read($diagram);
        return $out;
    }

    /**
     *     
     * @param array<mixed> $vars_data
     * @return array<mixed>
     **/
    function createIndiFamArrays(Tree $tree, array $vars_data, Settings $settings): array
    {
        $dot = $this->createDot($tree, $vars_data, $settings);
        $dot->createDOTDump();
        $settings->saveUserSettings($this, $tree, $dot->settings);
        return [$dot->individuals, $dot->families];
    }

    /**
     *     
     * @param array<mixed> $vars_data
     * 
     **/
    function createDot(Tree $tree, array $vars_data, Settings $settings, ?String $temp_dir = null): Dot
    {
        $dot = new Dot($tree, $this);
        $formSubmission = new FormSubmission($tree);
        $vars = $formSubmission->load($vars_data, $this);
        if (isset($temp_dir)) {
            $vars['temp_dir'] = $temp_dir;
        }
        $dot->setSettings($vars);
        $dot->settings['ancestor_levels'] = min($vars['ancestor_levels'], $dot->settings['limit_levels']);
        $dot->settings['descendant_levels'] = min($vars['descendant_levels'], $dot->settings['limit_levels']);
        return $dot;
    }


    /**
     * Additional translations for module.
     *
     * @param string $language
     *
     * @return string[]
     */

    public function customTranslations(string $language): array
    {
        $lang_dir   = $this->resourcesFolder() . 'lang/';
        $file       = $lang_dir . $language . '.mo';
        if (file_exists($file)) {
            // webtrees 2.3 replaced the library used by earlier versions with its own class
            if (!class_exists(Translation::class)) {
                // It reads a few bytes at a time, which is slow when done directly from the disk
                $stream = fopen('php://memory', 'w+b');
                fwrite($stream, file_get_contents($file));
                rewind($stream);
                return \Fisharebest\Webtrees\I18N\Translation::fromMoStream($stream)->toArray();
            }
            return (new Translation($file))->asArray();
        } else {
            return [];
        }
    }

    /** Return list of available output types
     *
     * @param array<mixed> $vars
     * @return array<string>
     */
    private function getOTypes(array $vars): array
    {
        $otypes = array();
        foreach ($vars['graphviz_config']["output"] as $fmt => $val) {
            if (isset($vars['graphviz_config']["output"][$fmt]["label"]) and isset($vars['graphviz_config']["output"][$fmt]["extension"])) {
                $lbl = $vars['graphviz_config']["output"][$fmt]["label"];
                $ext = $vars['graphviz_config']["output"][$fmt]["extension"];
                $otypes[$ext] = $lbl;
            }
        }
        return $otypes;
    }

    /**
     *  From https://stackoverflow.com/questions/4937478/strip-off-specific-parameter-from-urls-querystring
     *
     * @param $url
     * @param $param
     * @return string
     */
    private function strip_param_from_url(String $url, String $param): string
    {
        $base_url = strtok($url, '?');                   // Get the base URL
        $parsed_url = parse_url($url);                   // Parse it
        if (array_key_exists('query', $parsed_url)) {      // Only execute if there are parameters
            $query = $parsed_url['query'];               // Get the query string
            parse_str($query, $parameters);              // Convert Parameters into array
            unset($parameters[$param]);                  // Delete the one you want
            $new_query = http_build_query($parameters);  // Rebuilt query string
            $url = $base_url . '?' . $new_query;              // Finally URL is ready
        }
        return $url;
    }

    /**
     * A breaking change in webtrees 2.2.0 changes how the classes are retrieved.
     * This function allows support for both 2.1.X and 2.2.X versions
     * @template T of object
     * @param class-string<T> $class
     * @return T
     */
    static function getClass(string $class)
    {
        /** @phpstan-ignore-next-line */
        if (version_compare(Webtrees::VERSION, '2.2.0', '>=')) {
            return Registry::container()->get($class);
        } else {
            /** @phpstan-ignore-next-line */
            return app($class);
        }
    }

    /**
     * A breaking change in newer webtrees versions changed Individual::sex()
     * to return a Fisharebest\Webtrees\Enums\Sex enum instead of a plain
     * string. This normalises the result back to a string ('M', 'F', 'X',
     * or 'U') so it works on both old and new webtrees versions.
     *
     * @param mixed $sex
     * @return string
     */
    static function sexToString($sex): string
    {
        if ($sex instanceof \Fisharebest\Webtrees\Enums\Sex) {
            return $sex->value;
        }
        return (string) $sex;
    }

    /**
     * A breaking change in newer webtrees versions changed
     * ResponseFactory::response() to require a Fisharebest\Webtrees\Enums\HttpStatusCode
     * enum for its status code parameter, instead of a plain int. This
     * returns whichever type the installed webtrees version expects.
     *
     * @param int $code
     * @return \Fisharebest\Webtrees\Enums\HttpStatusCode|int
     */
    static function httpStatusCode(int $code)
    {
        $enum = '\Fisharebest\Webtrees\Enums\HttpStatusCode';
        if (class_exists($enum)) {
            return $enum::from($code);
        }
        return $code;
    }

    /**
     * A breaking change in newer webtrees versions removed
     * GedcomRecord::nameComparator() (a static factory returning a sort
     * closure) in favour of comparing GedcomRecord::sortName() strings
     * directly. This reproduces the exact same comparator logic on both
     * old and new webtrees versions.
     *
     * @param \Fisharebest\Webtrees\GedcomRecord $x
     * @param \Fisharebest\Webtrees\GedcomRecord $y
     * @return int
     */
    static function compareRecordNames($x, $y): int
    {
        if ($x->canShowName()) {
            if ($y->canShowName()) {
                if (method_exists(I18N::class, 'compare')) {
                    return I18N::compare($x->sortName(), $y->sortName());
                }
                return I18N::comparator()($x->sortName(), $y->sortName());
            }
            return -1;
        }
        if ($y->canShowName()) {
            return 1;
        }
        return 0;
    }
}

$moduleService = GVExport::getClass(ModuleService::class);
return new GVExport($moduleService);
