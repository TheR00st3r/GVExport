# Two images: "webtrees" is for development and gets the module mounted, see compose.yml. The default is for
# running it on a server and contains the module. Build it from the root of the repository:
#   docker build -f docker/Dockerfile -t webtrees .

# The fork only contains the sources of its changes to the scripts and styles, so build them
FROM node:24-slim AS assets
ADD https://github.com/TheR00st3r/webtrees.git#main /src
WORKDIR /src
RUN npm ci --no-audit --no-fund && npm run build

FROM php:8.4-apache AS webtrees

RUN apt-get update \
 && apt-get install -y --no-install-recommends graphviz fonts-dejavu fonts-liberation unzip \
    libfreetype-dev libjpeg62-turbo-dev libpng-dev libwebp-dev libicu-dev libzip-dev \
 && docker-php-ext-configure gd --with-freetype --with-jpeg --with-webp \
 && docker-php-ext-install -j"$(nproc)" exif gd intl pdo_mysql zip \
 && rm -rf /var/lib/apt/lists/*

RUN printf 'memory_limit=512M\nmax_input_vars=10000\n' > /usr/local/etc/php/conf.d/webtrees.ini \
 && printf '<Directory /var/www/html>\n  FallbackResource /index.php\n</Directory>\n' > /etc/apache2/conf-enabled/webtrees.conf

COPY --from=composer:2 /usr/bin/composer /usr/local/bin/composer

# The development branch, because that is what this fork has to be compatible with
ADD https://github.com/TheR00st3r/webtrees.git#main /var/www/html
COPY --from=assets /src/public /var/www/html/public
RUN COMPOSER_ALLOW_SUPERUSER=1 composer install --no-dev --no-interaction --prefer-dist --optimize-autoloader \
 && php index.php build:compile-po-files \
 && chown -R www-data:www-data data resources/lang # compiled translations are written on first use

FROM webtrees
RUN mv "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
 && printf 'upload_max_filesize=64M\npost_max_size=64M\n' > /usr/local/etc/php/conf.d/upload.ini
# The URLs contain the time of the last change, so browsers do not have to ask again
RUN a2enmod -q headers \
 && printf '<Directory /var/www/html/public>\n  Header set Cache-Control "public, max-age=31536000, immutable" "expr=%%{QUERY_STRING} =~ /^v=/"\n</Directory>\n' > /etc/apache2/conf-enabled/cache.conf
# Other modules that need changes for webtrees 2.3
ADD https://github.com/TheR00st3r/webtrees-fancy-research-links.git#main /var/www/html/modules_v4/webtrees-fancy-research-links
ADD https://github.com/TheR00st3r/hh_extended_family.git#main /var/www/html/modules_v4/hh_extended_family
ADD https://github.com/TheR00st3r/webtrees-otp-login.git#main /var/www/html/modules_v4/webtrees-otp-login
ADD https://github.com/TheR00st3r/webtrees-descendants-chart.git#main /var/www/html/modules_v4/webtrees-descendants-chart
ADD https://github.com/TheR00st3r/webtrees-statistics.git#main /var/www/html/modules_v4/webtrees-statistics
# Copies the backups to Google Drive. Needs a second container that runs worker.php. check.php sends an email if a backup is missing
COPY --from=rclone/rclone:1 /usr/local/bin/rclone /usr/local/bin/rclone
COPY docker/google-drive-backup /var/www/html/modules_v4/google-drive-backup
COPY module.php config.php latest-version.txt GPL-LICENSE.txt /var/www/html/modules_v4/GVExport/
COPY app /var/www/html/modules_v4/GVExport/app
COPY resources /var/www/html/modules_v4/GVExport/resources
VOLUME /var/www/html/data
HEALTHCHECK --interval=1m --timeout=10s --start-period=30s CMD curl -fsS -o /dev/null http://localhost/robots.txt
