#!/bin/bash
# Installs webtrees and imports /tmp/tree.gdz. Usage: setup.sh <tree-name>
set -euo pipefail
cd /var/www/html

tree=${1:?Usage: setup.sh <tree-name>}
archive=/tmp/tree.gdz

[ ! -e data/config.ini.php ] || { echo "Already installed. Reset first, see docker/compose.yml." >&2; exit 1; }
[ -r "$archive" ] || { echo "$archive is missing or not readable." >&2; exit 1; }

# Final step of the setup wizard: creates schema, default data, admin and config.ini.php
curl -fsS -o /dev/null http://localhost/ \
  -d step=6 -d lang=de -d dbtype=sqlite -d dbname=webtrees -d tblpfx=wt_ \
  --data-urlencode baseurl=http://localhost:8089 \
  -d wtname=Admin -d wtuser=admin -d wtpass=admin123 --data-urlencode wtemail=admin@example.com
# The wizard also answers 200 when it fails
[ -s data/config.ini.php ] || { echo "The webtrees setup wizard failed." >&2; exit 1; }

php index.php config-ini --rewrite-urls

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
unzip -q "$archive" -d "$work"
# webtrees rejects the malformed "0 OBJE @X1@" records found in some of its own exports
sed -i -E 's/^0 OBJE (@[^@]+@)/0 \1 OBJE/' "$work/gedcom.ged"

php index.php tree "$tree" --create --title="$tree"
# The CLI imports as a guest: with privacy on, living people would be indexed as "Private"
php index.php tree-setting "$tree" HIDE_LIVE_PEOPLE 0
php index.php tree-import "$tree" "$work/gedcom.ged"
php index.php tree-setting "$tree" HIDE_LIVE_PEOPLE --delete

rm "$work/gedcom.ged"
mkdir -p data/media
cp -r "$work/." data/media/

echo "Done: http://localhost:8089"
