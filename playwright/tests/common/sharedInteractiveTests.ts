import { test, expect } from '../../fixtures.ts';
import { loadGVExport } from '../common/utils.ts'

declare const Form: any; // Part of the tested page

export function runSharedInteractiveTests(role: 'guest' | 'user') {
    test.describe('Interactive diagram', () => {
        const tiles = '#rendering g.node a[*|href*="/individual/"]';

        test('generation buttons change the diagram', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            const before = await page.locator('#rendering g.node').count();
            await page.locator('[data-level="ancestor"][data-step="-1"]').click();
            await expect(page.locator('#gve_ancestor_level')).toHaveText('1');
            await expect(page.locator('#ancestor_levels')).toHaveValue('1');
            await expect.poll(() => page.locator('#rendering g.node').count()).toBeLessThan(before);
        });

        test('generation bands name the generations', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            await page.locator('[data-option="bands"]').click();
            await expect(page.locator('#gve_band_labels')).toContainText('Starting generation');
            await expect(page.locator('#gve_band_labels')).toContainText('Grandparents');
        });

        for (const type of ['decorated', 'combined']) {
            test('fold and unfold a branch in ' + type + ' diagram', async ({ page }) => {
                await loadGVExport(page);
                await expect(page.locator('#gve_layer')).toBeAttached();
                await page.locator('#diagtype_' + type).click();
                await expect(page.locator('#gve_layer')).toBeAttached();
                const people = () => page.evaluate('Interactive.graph && document.querySelector("#gve_layer") ? Interactive.boxes.size : -1');
                await expect.poll(people).toBe(17);

                await page.getByRole('button', { name: 'Fold branch: Matthew' }).dispatchEvent('click');
                await expect.poll(people).toBe(11);
                const unfold = page.getByRole('button', { name: 'Unfold branch: Matthew' });
                await expect(unfold).toHaveText('+6');
                await unfold.dispatchEvent('click');
                await expect.poll(people).toBe(17);
            });
        }

        test('card and relationship path', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            await page.locator('.hide-form').click();
            await page.locator(tiles).filter({ hasText: 'Joe BLOGGS' }).first().click();
            await expect(page.locator('.gve-card')).toContainText('Joe BLOGGS');
            await expect(page.locator('.gve-card')).toContainText('Starting generation');
            await page.getByText('Show relationship to another person').click();
            await page.locator(tiles).filter({ hasText: 'Matthew BLOGGS' }).first().click();
            await expect(page.locator('#gve_focus_text')).toHaveText('Joe BLOGGS → Matthew BLOGGS');
        });

        test('time slider fades people who were not alive', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            await page.locator('[data-option="timeline"]').click();
            await page.locator('#gve_year').fill('1850');
            await expect(page.locator('#gve_year_text')).toHaveText('1850: 1 people alive');
            // Guests don't see the dates of living people
            if (role === 'user') await expect(page.locator('[data-gve-out]').first()).toBeAttached();
        });

        const peopleCount = (page) => () => page.evaluate('document.querySelector("#gve_layer") ? Interactive.boxes.size : -1');

        test('undo and redo', async ({ page }) => {
            await loadGVExport(page);
            const undo = page.getByRole('button', { name: 'Undo' });
            await expect.poll(peopleCount(page)).toBe(17);
            await expect(undo).toBeDisabled();

            await page.getByRole('button', { name: 'Fold branch: Matthew' }).dispatchEvent('click');
            await expect.poll(peopleCount(page)).toBe(11);
            await page.locator('#include_ancestors').uncheck();
            await expect.poll(peopleCount(page)).toBeLessThan(11);

            await undo.click();
            await expect.poll(peopleCount(page)).toBe(11);
            await expect(page.locator('#include_ancestors')).toBeChecked();
            await undo.click();
            await expect.poll(peopleCount(page)).toBe(17);
            await expect(undo).toBeDisabled();
            await page.getByRole('button', { name: 'Redo' }).click();
            await expect.poll(peopleCount(page)).toBe(11);
        });

        test('templates change several settings, with one undo step', async ({ page }) => {
            await loadGVExport(page);
            await expect.poll(peopleCount(page)).toBe(17);
            await page.locator('[data-preset="descendants"]').click();
            await expect(page.locator('#include_ancestors')).not.toBeChecked();
            await expect.poll(peopleCount(page)).toBe(12);
            await page.getByRole('button', { name: 'Undo' }).click();
            await expect(page.locator('#include_ancestors')).toBeChecked();
            await expect.poll(peopleCount(page)).toBe(17);
        });

        test('number of people is always shown, without folded branches', async ({ page }) => {
            await loadGVExport(page);
            const count = page.locator('#gve_count_individuals');
            await expect(count).toHaveText('17');
            await page.locator('.gve-fold-open').first().click();
            await expect(count).not.toHaveText('17');
            await expect.poll(async () => String(await peopleCount(page)())).toBe(await count.textContent());
        });

        test('saved settings with the old default look get the new one', async ({ page }) => {
            const old = {
                indi_tile_shape: '0', male_col: '#add8e6', female_col: '#ffb6c1', other_gender_col: '#fceaa1', unknown_gender_col: '#cceecc',
                family_col: '#ffffee', background_col: '#eeeeee', indi_background_col: '#fefefe', border_col: '#606060', indi_border_col: '#606060',
                arrows_default: '#555555', font_colour_name: '#333333', font_colour_details: '#555555', ranksep: '100%', nodesep: '100%',
            };
            const save = async (look: typeof old) => {
                await loadGVExport(page);
                const saved = page.waitForResponse((response) => (response.request().postData() ?? '').includes(encodeURIComponent(look.male_col)));
                await page.evaluate((values) => {
                    Form.setFields(Object.entries(values).map(([id, value]) => [document.getElementById(id), value]));
                    Form.handleFormChange();
                }, look);
                await saved;
                await page.reload();
            };
            await save(old);
            await expect(page.locator('#background_col')).toHaveValue('#f8fafc');
            // Somebody chose a colour, so nothing is changed
            await save({...old, male_col: '#112233'});
            await expect(page.locator('#background_col')).toHaveValue('#eeeeee');
        });

        for (const type of ['decorated', 'combined']) {
            test('dark mode of the ' + type + ' diagram keeps colours chosen by the user', async ({ page }) => {
                await loadGVExport(page);
                await page.locator('#diagtype_' + type).click();
                await page.evaluate(() => document.documentElement.setAttribute('data-bs-theme', 'dark'));
                // The tile is rounded, so it is a path
                const tile = page.locator('#rendering g.node path[fill="#ffffff"]').first();
                const name = page.locator('#rendering g.node text').filter({ hasText: 'Joe BLOGGS' }).first();
                await expect(tile).not.toHaveCSS('fill', 'rgb(255, 255, 255)');
                await expect(name).not.toHaveCSS('fill', 'rgb(30, 41, 59)');

                await page.evaluate(() => {
                    Form.setFields([[document.getElementById('background_col'), '#ffeedd']]);
                    Form.handleFormChange();
                });
                await expect(tile).toHaveCSS('fill', 'rgb(255, 255, 255)');
                await expect(name).toHaveCSS('fill', 'rgb(30, 41, 59)');
            });
        }

        test('menu works with the keyboard and escape closes one thing at a time', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            await page.locator(tiles).filter({ hasText: 'Joe BLOGGS' }).first().focus();
            await page.keyboard.press('Enter');
            await expect(page.getByRole('button', { name: "Open individual's page" })).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(page.locator('#context_menu')).toBeHidden();
            await expect(page.locator('.sidebar')).toBeVisible();
            await page.keyboard.press('Escape');
            await expect(page.locator('.sidebar')).toBeHidden();
            await page.keyboard.press('Escape');
            await expect(page.locator('.sidebar')).toBeHidden();
        });

        test('whole diagram can be shown next to the sidebar', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            await page.getByRole('button', { name: 'Show whole diagram' }).click();
            await expect.poll(async () => {
                const sidebar = await page.locator('.sidebar').boundingBox();
                const view = await page.locator('#rendering').boundingBox();
                const svg = await page.locator('#rendering svg').boundingBox();
                return view.x >= sidebar.x + sidebar.width && svg.x >= view.x && svg.x + svg.width <= view.x + view.width
                    && svg.y >= view.y && svg.y + svg.height <= view.y + view.height;
            }).toBe(true);
        });

        test('zoomed far out, a simple drawing replaces the diagram', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('.gve-fold').first()).toBeVisible();
            await expect(page.locator('#gve_overview')).toBeHidden();

            await page.evaluate('panzoomInst.zoomAbs(0, 0, 0.1)');
            await expect(page.locator('#gve_overview')).toBeVisible();
            await expect(page.locator('#rendering svg')).toHaveCSS('opacity', '0');
            const drawn = await page.locator('#gve_overview').evaluate((canvas: HTMLCanvasElement) =>
                canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data.some((value) => value > 0));
            expect(drawn).toBe(true);
            const labels = await page.evaluate('Interactive.nodes.length > 3 && Interactive.getSurnameLabels(0.1).every((label) => label.text !== "")');
            expect(labels).toBe(true);

            await page.evaluate('panzoomInst.zoomAbs(0, 0, 1)');
            await expect(page.locator('#gve_overview')).toBeHidden();
            await expect(page.locator('#rendering svg')).toHaveCSS('opacity', '1');
        });

        test('number of people is shown while a large diagram is arranged', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            await page.evaluate(`Diagram.svg.drawings.clear(); Diagram.svg.layout = () => new Promise(() => {}); updateRender();`);
            await expect(page.locator('#gve_loading')).toHaveText(/^Arranging \d+ people…$/);
        });

        test('drawings of large diagrams are kept encrypted for the next visit', async ({ page }) => {
            await loadGVExport(page);
            const result = await page.evaluate(`(async () => {
                const dot = 'x'.repeat(600000);
                await (await Diagram.svg.openStorage(dot)).save('<svg>Joe</svg>');
                const saved = await (await Diagram.svg.openStorage(dot)).load();
                const other = await (await Diagram.svg.openStorage(dot + 'y')).load();
                const cache = await caches.open('gvexport');
                const texts = await Promise.all((await cache.keys()).map(async (name) => (await cache.match(name)).text()));
                return [saved, other, texts.length, texts.some((text) => text.includes('Joe')), await Diagram.svg.openStorage('small')];
            })()`);
            expect(result).toEqual(['<svg>Joe</svg>', null, 1, false, null]);
        });

        test('photos are loaded when they come into view', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            const waiting = await page.evaluate(`(() => {
                const svg = rendering.querySelector('svg');
                svg.insertAdjacentHTML('beforeend', '<image data-href="data:," width="999" height="999"/><image data-href="data:," x="99999" width="99" height="99"/>');
                Interactive.loadPhotos();
                const count = (element) => element.querySelectorAll('image[data-href]').length;
                return [count(svg), count(Data.download.copyDiagram()), count(svg)];
            })()`);
            expect(waiting).toEqual([1, 0, 1]);
        });

        test('a newer diagram replaces one that is still being placed', async ({ page }) => {
            await loadGVExport(page);
            await expect(page.locator('#rendering svg')).toBeVisible();
            const results = await page.evaluate(`(async () => {
                const first = Diagram.svg.layout('digraph {a -> b}', []).catch((error) => error);
                const second = Diagram.svg.layout('digraph {c -> d}', []);
                return [await first, (await second).includes('<title>c</title>')];
            })()`);
            expect(results).toEqual([null, true]);
        });

        test('resetting has to be confirmed', async ({ page }) => {
            await loadGVExport(page);
            await page.locator('#gve_reset').click();
            await expect(page.locator('#modal')).toContainText('Reset all settings');
            await page.locator('#modal-cancel').click();
            await expect(page.locator('#modal')).toHaveCount(0);
        });

        test('phone layout', async ({ page }) => {
            await page.setViewportSize({ width: 393, height: 727 });
            await loadGVExport(page);
            await expect(page.locator('#gve_layer')).toBeAttached();
            await expect(page.locator('.sidebar')).toBeHidden();
            await expect(page.locator('[data-option="bands"]')).toBeHidden();
            await page.locator('#gve_toolbar_toggle').click();
            await expect(page.locator('[data-option="bands"]')).toBeVisible();
            await page.locator('#gve_toolbar_toggle').click();

            await page.locator(tiles).filter({ hasText: 'Joe BLOGGS' }).first().click();
            await expect(page.locator('.gve-card')).toBeVisible();
            await expect.poll(async () => {
                const menu = await page.locator('#context_menu').boundingBox();
                return menu.x === 0 && Math.round(menu.width) === 393 && Math.round(menu.y + menu.height) === 727;
            }).toBe(true);
        });
    });
}
