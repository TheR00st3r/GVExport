import { test, expect } from '../../fixtures.ts';
import { loadGVExport } from '../common/utils.ts'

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
